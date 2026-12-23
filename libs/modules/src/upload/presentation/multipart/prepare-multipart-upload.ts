import '@fastify/multipart';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs';
import { readdir, rm, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  HttpException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { MultipartFile } from '@fastify/multipart';
import type { AuthenticatedApiKey, AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { isPostgresUuid, positiveIntEnv } from '@nestjs-fastify-nx/shared';
import {
  assertMagicBytesMatch,
  assertMimeAllowed,
  assertSizeWithinLimit,
} from '../../domain/entities/stored-file.entity';
import { readUploadLimits, UPLOAD_MAGIC_BYTE_COUNT } from '../../application/upload-limits';

export interface PreparedMultipartUpload {
  open: () => ReadStream;
  contentType: string;
  size: number;
  digest: string;
  signal: AbortSignal;
}

const UNCAPPED_PART_LIMITS = (fileSize: number) => ({
  fileSize,
  files: Number.MAX_SAFE_INTEGER,
  fields: Number.MAX_SAFE_INTEGER,
  parts: Number.MAX_SAFE_INTEGER,
});

const DEFAULT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 900_000;
const DEFAULT_MAX_CONCURRENT_REQUESTS = 4;
const DEFAULT_MAX_CONCURRENT_REQUESTS_PER_USER = 2;
const DEFAULT_STALL_WINDOW_MS = 30_000;
const MINIMUM_BYTES_PER_WINDOW = 64 * 1024;
const CAPACITY_RETRY_AFTER_SECONDS = '1';
const SPOOL_FULL_RETRY_AFTER_SECONDS = '30';
const SPOOL_FILE_PREFIX = 'upload-';
const prepared = new WeakMap<FastifyRequest, Promise<PreparedMultipartUpload[]>>();
let activeRequests = 0;
let spoolSweptAt = 0;
const activeRequestsByOwner = new Map<string, number>();

export function prepareMultipartUploads(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<PreparedMultipartUpload[]> {
  const existing = prepared.get(request);
  if (existing) return existing;
  const paths: string[] = [];
  const result = prepare(request, reply, paths);
  prepared.set(request, result);
  let cleanupStarted = false;
  const cleanup = (): void => {
    if (cleanupStarted) return;
    cleanupStarted = true;
    void result
      .catch(() => undefined)
      .then(async () => {
        for (const path of paths) {
          await unlink(path).catch((error: unknown) =>
            request.log.error({ err: error }, 'Upload temporary file cleanup failed'),
          );
        }
      });
  };
  finished(reply.raw, cleanup);
  return result;
}

export async function prepareMultipartUpload(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<PreparedMultipartUpload> {
  const files = await prepareMultipartUploads(request, reply);
  if (files.length !== 1) throw new BadRequestException('Exactly one file is required.');
  return files[0];
}

function uploadOwnerOf(request: FastifyRequest): string {
  const authenticated = request as FastifyRequest & {
    user?: AuthenticatedSession;
    apiKey?: AuthenticatedApiKey;
  };
  if (authenticated.apiKey) return `api-key:${authenticated.apiKey.apiKeyId}`;
  if (authenticated.user) return `user:${authenticated.user.userId}`;
  return `ip:${request.ip}`;
}

function rejectAtCapacity(reply: FastifyReply, message: string): never {
  void reply.header('retry-after', CAPACITY_RETRY_AFTER_SECONDS);
  throw new HttpException(message, 429);
}

function reserveSlot(request: FastifyRequest, reply: FastifyReply): () => void {
  const owner = uploadOwnerOf(request);
  const ownerActive = activeRequestsByOwner.get(owner) ?? 0;
  const ownerMaximum = positiveIntEnv(
    'UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER',
    DEFAULT_MAX_CONCURRENT_REQUESTS_PER_USER,
  );
  if (ownerActive >= ownerMaximum)
    rejectAtCapacity(reply, 'Too many concurrent uploads for this account. Retry shortly.');
  const maximum = positiveIntEnv('UPLOAD_MAX_CONCURRENT_REQUESTS', DEFAULT_MAX_CONCURRENT_REQUESTS);
  if (activeRequests >= maximum) rejectAtCapacity(reply, 'Upload capacity reached. Retry shortly.');
  activeRequests += 1;
  activeRequestsByOwner.set(owner, ownerActive + 1);
  return () => {
    activeRequests -= 1;
    const remaining = (activeRequestsByOwner.get(owner) ?? 1) - 1;
    if (remaining > 0) activeRequestsByOwner.set(owner, remaining);
    else activeRequestsByOwner.delete(owner);
  };
}

function sweepAbandonedSpoolFiles(request: FastifyRequest, directory: string): void {
  const maximumAgeMs = 2 * positiveIntEnv('UPLOAD_REQUEST_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
  const now = Date.now();
  if (now - spoolSweptAt < maximumAgeMs) return;
  spoolSweptAt = now;
  void removeSpoolFilesOlderThan(directory, now - maximumAgeMs).catch((error: unknown) =>
    request.log.error({ err: error }, 'Upload spool sweep failed'),
  );
}

function isSpoolFile(name: string): boolean {
  return name.startsWith(SPOOL_FILE_PREFIX) && isPostgresUuid(name.slice(SPOOL_FILE_PREFIX.length));
}

export async function removeSpoolFilesOlderThan(
  directory: string,
  cutoffMs: number,
): Promise<void> {
  for (const name of await readdir(directory)) {
    if (!isSpoolFile(name)) continue;
    const path = join(directory, name);
    const entry = await stat(path).catch(() => undefined);
    if (entry && entry.mtimeMs < cutoffMs) await rm(path, { force: true });
  }
}

function isOutOfSpace(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOSPC';
}

function clientClosedUpload(): BadRequestException {
  return new BadRequestException(
    'The client closed the connection before the upload was complete.',
  );
}

function abortWhenStalled({ raw }: FastifyRequest, abort: () => void): () => void {
  let received = raw.socket.bytesRead;
  const timer = setInterval(
    () => {
      const progress = raw.socket.bytesRead - received;
      received = raw.socket.bytesRead;
      if (!raw.complete && progress < MINIMUM_BYTES_PER_WINDOW) abort();
    },
    positiveIntEnv('UPLOAD_STALL_WINDOW_MS', DEFAULT_STALL_WINDOW_MS),
  );
  timer.unref();
  return () => clearInterval(timer);
}

function acquireRequest(request: FastifyRequest, reply: FastifyReply): AbortSignal {
  if (request.raw.destroyed || reply.raw.destroyed) return AbortSignal.abort(clientClosedUpload());
  const releaseSlot = reserveSlot(request, reply);
  const controller = new AbortController();
  const abortForClient = (): void => controller.abort(clientClosedUpload());
  const timer = setTimeout(
    () => controller.abort(),
    positiveIntEnv('UPLOAD_REQUEST_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
  );
  timer.unref();
  const stopWatching = abortWhenStalled(request, () => controller.abort());
  let released = false;
  const release = (closedBeforeReply?: Error | null): void => {
    if (released) return;
    released = true;
    releaseSlot();
    clearTimeout(timer);
    stopWatching();
    controller.abort(closedBeforeReply ? clientClosedUpload() : undefined);
    request.raw.off('aborted', abortForClient);
  };
  request.raw.once('aborted', abortForClient);
  finished(reply.raw, release);
  return controller.signal;
}

function openSpoolDirectory(request: FastifyRequest): string {
  const dedicatedSpool = process.env['UPLOAD_SPOOL_DIR']?.trim();
  if (!dedicatedSpool) return tmpdir();
  sweepAbandonedSpoolFiles(request, dedicatedSpool);
  return dedicatedSpool;
}

interface UploadSpool {
  readonly directory: string;
  readonly paths: string[];
  readonly signal: AbortSignal;
}

async function receiveFiles(
  request: FastifyRequest,
  { directory, paths, signal }: UploadSpool,
): Promise<PreparedMultipartUpload[]> {
  const maximum = readUploadLimits().maxFileBytes;
  const maxFiles = positiveIntEnv('UPLOAD_MAX_FILES', 10);
  const budget = { remaining: positiveIntEnv('UPLOAD_MAX_TOTAL_BYTES', DEFAULT_MAX_TOTAL_BYTES) };
  const files: PreparedMultipartUpload[] = [];
  for await (const part of request.parts({ limits: UNCAPPED_PART_LIMITS(maximum) })) {
    signal.throwIfAborted();
    if (part.type !== 'file' || part.fieldname !== 'file')
      throw new BadRequestException('Only file fields named file are accepted.');
    if (files.length >= maxFiles)
      throw new PayloadTooLargeException('Upload exceeds the file count limit.');
    assertMimeAllowed(part.mimetype);
    const filepath = join(directory, `${SPOOL_FILE_PREFIX}${randomUUID()}`);
    paths.push(filepath);
    files.push(await saveFile(part, { filepath, maximum, budget, signal }));
  }
  if (files.length === 0) throw new BadRequestException('At least one file is required.');
  return files;
}

function isMultipartParserError(error: unknown): error is Error & { statusCode: number } {
  return (
    error instanceof Error &&
    'statusCode' in error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('FST_') &&
    typeof error.statusCode === 'number'
  );
}

function isUncodedParserError(error: unknown): error is Error {
  return (
    error instanceof Error && Object.getPrototypeOf(error) === Error.prototype && !('code' in error)
  );
}

function rethrowUploadFailure(error: unknown, reply: FastifyReply): never {
  if (isOutOfSpace(error)) {
    void reply.header('retry-after', SPOOL_FULL_RETRY_AFTER_SECONDS);
    throw new ServiceUnavailableException('Upload spool is full. Retry shortly.', { cause: error });
  }
  if (isMultipartParserError(error)) {
    throw new HttpException('Invalid multipart upload.', error.statusCode, { cause: error });
  }
  if (isUncodedParserError(error)) {
    throw new BadRequestException('Invalid multipart upload.', { cause: error });
  }
  throw error;
}

async function prepare(
  request: FastifyRequest,
  reply: FastifyReply,
  paths: string[],
): Promise<PreparedMultipartUpload[]> {
  if (!request.isMultipart()) throw new BadRequestException('Expected multipart/form-data.');
  const signal = acquireRequest(request, reply);
  signal.throwIfAborted();
  const directory = openSpoolDirectory(request);
  const abort = (): void => {
    request.raw.destroy();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await receiveFiles(request, { directory, paths, signal });
  } catch (error) {
    discardUnreadBody(request);
    signal.throwIfAborted();
    return rethrowUploadFailure(error, reply);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function discardUnreadBody(request: FastifyRequest): void {
  request.raw.unpipe();
  request.raw.resume();
}

async function saveFile(
  part: MultipartFile,
  options: {
    filepath: string;
    maximum: number;
    budget: { remaining: number };
    signal: AbortSignal;
  },
): Promise<PreparedMultipartUpload> {
  const hash = createHash('sha256');
  const signature = Buffer.alloc(UPLOAD_MAGIC_BYTE_COUNT);
  let size = 0;
  const inspect = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (size < UPLOAD_MAGIC_BYTE_COUNT)
        chunk.copy(signature, size, 0, UPLOAD_MAGIC_BYTE_COUNT - size);
      size += chunk.length;
      options.budget.remaining -= chunk.length;
      if (options.budget.remaining < 0 || size > options.maximum) {
        callback(new PayloadTooLargeException('Upload exceeds the byte limit.'));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(
    part.file,
    inspect,
    createWriteStream(options.filepath, { flags: 'wx', mode: 0o600 }),
    { signal: options.signal },
  );
  if (part.file.truncated) throw new PayloadTooLargeException('File exceeds the byte limit.');
  assertSizeWithinLimit(size, options.maximum);
  assertMagicBytesMatch(
    signature.subarray(0, Math.min(size, UPLOAD_MAGIC_BYTE_COUNT)),
    part.mimetype,
  );
  return {
    open: () => createReadStream(options.filepath),
    contentType: part.mimetype,
    size,
    digest: hash.digest('hex'),
    signal: options.signal,
  };
}
