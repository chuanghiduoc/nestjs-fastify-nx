import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type {
  ObjectExpiryPort,
  ObjectMetadata,
  PresignedUpload,
  PresignUploadOptions,
  StoragePort,
  StorageReadStream,
  StoredObject,
  StreamUploadOptions,
} from '@nestjs-fastify-nx/core';

export const BUCKET = 'uploads';

interface StoredBody {
  readonly body: Buffer;
  readonly contentType: string;
  readonly storedAt: Date;
}

export class InMemoryObjectStorage implements StoragePort, ObjectExpiryPort {
  private readonly objects = new Map<string, StoredBody>();
  openStreams = 0;

  put(key: string, body: Buffer, stored: Partial<Omit<StoredBody, 'body'>> = {}): string {
    this.objects.set(key, { body, contentType: 'image/png', storedAt: new Date(), ...stored });
    return key;
  }

  keys(): string[] {
    return [...this.objects.keys()].sort();
  }

  clear(): void {
    this.objects.clear();
    this.openStreams = 0;
  }

  async uploadStream(
    key: string,
    body: Readable,
    { contentType, size }: StreamUploadOptions,
  ): Promise<StoredObject> {
    this.put(key, await buffer(body), { contentType });
    return { key, bucket: BUCKET, size };
  }

  presignUpload(
    key: string,
    { maxBytes, expiresInSeconds = 0 }: PresignUploadOptions,
  ): Promise<PresignedUpload> {
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
    const url = 'https://storage.test';
    return Promise.resolve({ url, fields: {}, key, bucket: BUCKET, expiresAt, maxBytes });
  }

  head(key: string): Promise<ObjectMetadata | null> {
    const stored = this.objects.get(key);
    if (!stored) return Promise.resolve(null);
    const { body, contentType } = stored;
    const etag = createHash('sha256').update(body).digest('hex');
    return Promise.resolve({ contentType, size: body.length, bucket: BUCKET, etag });
  }

  getSignedUrl(key: string): Promise<string> {
    return Promise.resolve(`https://storage.test/${key}`);
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }

  async finalize(sourceKey: string, finalKey: string, expectedEtag: string): Promise<void> {
    const source = await this.head(sourceKey);
    if (source?.etag !== expectedEtag) throw new Error('The staged object changed');
    this.objects.set(finalKey, await this.read(sourceKey));
  }

  async readRange(key: string, byteCount: number): Promise<Buffer> {
    return (await this.read(key)).body.subarray(0, byteCount);
  }

  async readStream(key: string): Promise<StorageReadStream> {
    const { body } = await this.read(key);
    this.openStreams += 1;
    return {
      [Symbol.asyncIterator]: () => Readable.from([body])[Symbol.asyncIterator](),
      close: () => {
        this.openStreams -= 1;
      },
    };
  }

  deleteObjectsOlderThan(prefix: string, cutoff: Date): Promise<number> {
    const expired = [...this.objects].filter(
      ([key, { storedAt }]) => key.startsWith(`${prefix}/`) && storedAt < cutoff,
    );
    for (const [key] of expired) this.objects.delete(key);
    return Promise.resolve(expired.length);
  }

  private read(key: string): Promise<StoredBody> {
    const stored = this.objects.get(key);
    return stored ? Promise.resolve(stored) : Promise.reject(new Error(`No object at ${key}`));
  }
}
