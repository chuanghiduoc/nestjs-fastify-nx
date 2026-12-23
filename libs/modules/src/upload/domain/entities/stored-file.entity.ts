import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, fieldProblem, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { ALLOWED_MIME_TYPES, detectFileType, MIME_EXTENSIONS } from '../file-signature';
import type { MalwareScanOutcome } from '../malware-scan-outcome';
import type { StoredFileStatus } from '../stored-file-status';

export const STAGING_PREFIX = 'uploads';

export interface StoredFileProps {
  id: string;
  organizationId: string;
  userId: string;
  sourceKey: string;
  key: string;
  bucket: string;
  contentType: string;
  size: number;
  etag: string;
  status: StoredFileStatus;
  scanOutcome?: MalwareScanOutcome;
}

// FINALIZING → VERIFYING → READY | REJECTED. Every write in the flow is a compare-and-set on the
// expected status, so a duplicate confirm or a retried verify job can never skip a step or resurrect
// a rejected object.
export class StoredFile {
  private constructor(private readonly props: StoredFileProps) {}

  static create(props: StoredFileProps): StoredFile {
    return new StoredFile(props);
  }

  get id(): string {
    return this.props.id;
  }
  get organizationId(): string {
    return this.props.organizationId;
  }
  get userId(): string {
    return this.props.userId;
  }
  get sourceKey(): string {
    return this.props.sourceKey;
  }
  get key(): string {
    return this.props.key;
  }
  get bucket(): string {
    return this.props.bucket;
  }
  get contentType(): string {
    return this.props.contentType;
  }
  get size(): number {
    return this.props.size;
  }
  get etag(): string {
    return this.props.etag;
  }
  get status(): StoredFileStatus {
    return this.props.status;
  }
  get scanOutcome(): MalwareScanOutcome | undefined {
    return this.props.scanOutcome;
  }

  withStatus(status: StoredFileStatus): StoredFile {
    return new StoredFile({ ...this.props, status });
  }
}

function mimeNotAllowed(contentType: string, path: string): DomainException {
  return new DomainException(
    fieldProblem({
      kind: 'validation',
      code: ERROR_CODES.UPLOAD_MIME_NOT_ALLOWED,
      violationCode: 'mime_not_allowed',
      messageKey: I18N_KEYS.errors.upload.mime_not_allowed,
      path,
      message: `Mime type "${contentType}" is not allowed`,
    }),
  );
}

/** The extension the storage key must carry for a mime type the allow-list accepts. */
export function extensionForMimeType(contentType: string): string {
  const extension = MIME_EXTENSIONS.get(contentType);
  if (!extension) throw mimeNotAllowed(contentType, 'contentType');
  return extension;
}

export function assertMimeAllowed(contentType: string): void {
  if (ALLOWED_MIME_TYPES.has(contentType)) return;
  throw mimeNotAllowed(contentType, 'key');
}

export function assertSizeWithinLimit(size: number, maxBytes: number): void {
  if (size > 0 && size <= maxBytes) return;
  throw new DomainException(
    fieldProblem({
      kind: 'validation',
      code: ERROR_CODES.UPLOAD_SIZE_OUT_OF_RANGE,
      violationCode: 'size_out_of_range',
      messageKey: I18N_KEYS.errors.upload.size_out_of_range,
      path: 'key',
      message: `Object size ${size} bytes is outside the allowed range (1..${maxBytes})`,
      args: { size, max: maxBytes },
    }),
  );
}

export function organizationStorageFull(maxBytes: number): DomainException {
  return new DomainException(
    fieldProblem({
      kind: 'conflict',
      code: ERROR_CODES.ORGANIZATION_STORAGE_FULL,
      messageKey: I18N_KEYS.errors.upload.organization_storage_full,
      path: 'size',
      message: `The files of the organization would exceed its limit of ${maxBytes} bytes`,
      args: { max: maxBytes },
    }),
  );
}

/**
 * The declared Content-Type is attacker-controlled: it is whatever the client asked the presign
 * policy to pin. Only the leading bytes prove what the object actually is.
 */
export function assertMagicBytesMatch(head: Buffer, declaredContentType: string): void {
  const detected = detectFileType(head);

  if (!detected) {
    throw new DomainException(
      fieldProblem({
        kind: 'validation',
        code: ERROR_CODES.UPLOAD_MAGIC_BYTES_UNKNOWN,
        violationCode: 'magic_bytes_unknown',
        messageKey: I18N_KEYS.errors.upload.magic_bytes_unknown,
        path: 'key',
        message: 'Object has no recognized binary signature',
      }),
    );
  }

  if (detected.mimeType !== declaredContentType) {
    throw new DomainException(
      fieldProblem({
        kind: 'validation',
        code: ERROR_CODES.UPLOAD_MAGIC_BYTES_MISMATCH,
        violationCode: 'magic_bytes_mismatch',
        messageKey: I18N_KEYS.errors.upload.magic_bytes_mismatch,
        path: 'key',
        message: 'Magic bytes do not match the declared Content-Type',
      }),
    );
  }
}

/** A key outside the caller's own prefix is reported as missing so object existence stays private. */
export interface SourceKeyOwner {
  readonly organizationId: string;
  readonly userId: string;
}

export function assertOwnsSourceKey(sourceKey: string, owner: SourceKeyOwner): void {
  const [prefix, userId, organizationId, ...file] = sourceKey.split('/');
  const issuedToOwner =
    prefix === STAGING_PREFIX &&
    userId === owner.userId &&
    organizationId === owner.organizationId &&
    file.length === 1;
  if (!issuedToOwner) throw objectNotFound();
}

export function objectNotFound(): DomainException {
  return new DomainException(
    fieldProblem({
      kind: 'not_found',
      // Generic: the 404 status already says everything a client can act on here.
      code: ERROR_CODES.NOT_FOUND,
      violationCode: 'object_not_found',
      messageKey: I18N_KEYS.errors.upload.object_not_found,
      path: 'key',
      message: 'No object stored at that key',
    }),
  );
}
