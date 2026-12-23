import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  envFlag,
  nodeEnvShape,
  outboxRelayEnvShape,
  parseEnvOrThrow,
  refineDatabasePoolBounds,
  refineDatabaseUrlProd,
  refineMailProd,
  refineOutboxRetryBounds,
  refineRedisQueuePasswordProd,
  refineStorageProd,
  refineLocalStorageSigningProd,
  storageEnvShape,
} from './env-schema';

describe('envFlag', () => {
  it('defaults to the given value when unset', () => {
    const schema = z.object({ FLAG: envFlag('true') });
    expect(schema.parse({}).FLAG).toBe(true);
    expect(z.object({ FLAG: envFlag('false') }).parse({}).FLAG).toBe(false);
  });

  it('only treats the literal string "true" as true', () => {
    const schema = z.object({ FLAG: envFlag('false') });
    expect(schema.parse({ FLAG: 'true' }).FLAG).toBe(true);
    expect(schema.parse({ FLAG: 'false' }).FLAG).toBe(false);
    expect(schema.parse({ FLAG: 'yes' }).FLAG).toBe(false);
  });
});

describe('nodeEnvShape', () => {
  it('refuses a LOG_PRETTY value that the logger would read as true', () => {
    const schema = z.object(nodeEnvShape());
    expect(schema.parse({}).LOG_PRETTY).toBe('true');
    expect(() => schema.parse({ LOG_PRETTY: 'False' })).toThrow();
  });
});

describe('storageEnvShape', () => {
  it('gives the storage adapters the bucket name without the spaces around it', () => {
    const { STORAGE_BUCKET } = z.object(storageEnvShape()).parse({ STORAGE_BUCKET: ' invoices ' });
    expect(STORAGE_BUCKET).toBe('invoices');
  });
});

describe('outboxRelayEnvShape', () => {
  it('rejects a poll interval below the unified 100ms floor', () => {
    const schema = z.object(outboxRelayEnvShape());
    expect(() => schema.parse({ OUTBOX_POLL_INTERVAL_MS: '50' })).toThrow();
  });

  it('rejects a poll interval above the unified 60s ceiling', () => {
    const schema = z.object(outboxRelayEnvShape());
    expect(() => schema.parse({ OUTBOX_POLL_INTERVAL_MS: '60001' })).toThrow();
  });

  it('rejects a max-attempts value above the unified cap of 100', () => {
    const schema = z.object(outboxRelayEnvShape());
    expect(() => schema.parse({ OUTBOX_MAX_ATTEMPTS: '101' })).toThrow();
  });
});

describe('refineDatabasePoolBounds', () => {
  it('flags DATABASE_POOL_MIN greater than DATABASE_POOL_MAX', () => {
    const schema = z
      .object({ DATABASE_POOL_MIN: z.number(), DATABASE_POOL_MAX: z.number() })
      .superRefine(refineDatabasePoolBounds);
    expect(() => schema.parse({ DATABASE_POOL_MIN: 5, DATABASE_POOL_MAX: 1 })).toThrow(
      /DATABASE_POOL_MIN/,
    );
  });
});

describe('refineOutboxRetryBounds', () => {
  it('flags OUTBOX_RETRY_BASE_MS greater than OUTBOX_RETRY_MAX_MS', () => {
    const schema = z
      .object({ OUTBOX_RETRY_BASE_MS: z.number(), OUTBOX_RETRY_MAX_MS: z.number() })
      .superRefine(refineOutboxRetryBounds);
    expect(() =>
      schema.parse({ OUTBOX_RETRY_BASE_MS: 10_000, OUTBOX_RETRY_MAX_MS: 1_000 }),
    ).toThrow(/OUTBOX_RETRY_BASE_MS/);
  });
});

describe('refineDatabaseUrlProd', () => {
  it('rejects a non-postgres scheme', () => {
    const schema = z.object({ DATABASE_URL: z.string() }).superRefine(refineDatabaseUrlProd);
    expect(() => schema.parse({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('accepts postgres and postgresql schemes', () => {
    const schema = z.object({ DATABASE_URL: z.string() }).superRefine(refineDatabaseUrlProd);
    expect(() => schema.parse({ DATABASE_URL: 'postgres://localhost/db' })).not.toThrow();
    expect(() => schema.parse({ DATABASE_URL: 'postgresql://localhost/db' })).not.toThrow();
  });

  it('accepts a connection through a Unix socket, which has no host in the URL', () => {
    const schema = z.object({ DATABASE_URL: z.string() }).superRefine(refineDatabaseUrlProd);
    expect(() =>
      schema.parse({ DATABASE_URL: 'postgresql://app:secret@/db?host=/var/run/postgresql' }),
    ).not.toThrow();
  });
});

describe('refineStorageProd', () => {
  it('rejects default minio credentials', () => {
    const schema = z
      .object({ STORAGE_ACCESS_KEY: z.string(), STORAGE_SECRET_KEY: z.string() })
      .superRefine(refineStorageProd);
    expect(() =>
      schema.parse({ STORAGE_ACCESS_KEY: 'minioadmin', STORAGE_SECRET_KEY: 'real' }),
    ).toThrow(/STORAGE_ACCESS_KEY/);
  });

  it('skips S3 credential checks for the local driver', () => {
    const schema = z
      .object({
        STORAGE_DRIVER: z.enum(['s3', 'local']),
        STORAGE_ACCESS_KEY: z.string(),
        STORAGE_SECRET_KEY: z.string(),
      })
      .superRefine(refineStorageProd);
    expect(() =>
      schema.parse({
        STORAGE_DRIVER: 'local',
        STORAGE_ACCESS_KEY: 'minioadmin',
        STORAGE_SECRET_KEY: 'minioadmin',
      }),
    ).not.toThrow();
  });
});

describe('refineLocalStorageSigningProd', () => {
  const schema = z
    .object({
      STORAGE_DRIVER: z.enum(['s3', 'local']),
      STORAGE_LOCAL_SIGNING_SECRET: z.string().optional(),
      STORAGE_PUBLIC_ENDPOINT: z.string().optional(),
    })
    .superRefine(refineLocalStorageSigningProd);

  it('requires a signing secret and public endpoint for the local driver', () => {
    expect(() => schema.parse({ STORAGE_DRIVER: 'local' })).toThrow(
      /STORAGE_LOCAL_SIGNING_SECRET[\s\S]*STORAGE_PUBLIC_ENDPOINT/,
    );
    expect(() =>
      schema.parse({
        STORAGE_DRIVER: 'local',
        STORAGE_LOCAL_SIGNING_SECRET: 's'.repeat(32),
        STORAGE_PUBLIC_ENDPOINT: 'https://api.example.com',
      }),
    ).not.toThrow();
  });

  it('ignores the s3 driver', () => {
    expect(() => schema.parse({ STORAGE_DRIVER: 's3' })).not.toThrow();
  });
});

describe('refineRedisQueuePasswordProd', () => {
  it('requires a queue password', () => {
    const schema = z
      .object({ REDIS_QUEUE_PASSWORD: z.string().optional() })
      .superRefine(refineRedisQueuePasswordProd);
    expect(() => schema.parse({})).toThrow(/REDIS_QUEUE_PASSWORD/);
    expect(() => schema.parse({ REDIS_QUEUE_PASSWORD: 'pw' })).not.toThrow();
  });
});

describe('refineMailProd', () => {
  const base = {
    MAIL_HOST: 'smtp.example.com',
    MAIL_DEFAULT_EMAIL: 'ops@example.com',
    MAIL_USER: '',
    MAIL_IGNORE_TLS: false,
    MAIL_SECURE: false,
    MAIL_REQUIRE_TLS: false,
  };
  const schema = z
    .object({
      MAIL_HOST: z.string(),
      MAIL_DEFAULT_EMAIL: z.string(),
      MAIL_USER: z.string(),
      MAIL_IGNORE_TLS: z.boolean(),
      MAIL_SECURE: z.boolean(),
      MAIL_REQUIRE_TLS: z.boolean(),
    })
    .superRefine(refineMailProd);

  it('skips TLS checks when MAIL_USER is unset', () => {
    expect(() => schema.parse(base)).not.toThrow();
  });

  it('requires TLS when MAIL_USER is set', () => {
    expect(() => schema.parse({ ...base, MAIL_USER: 'user' })).toThrow(/MAIL_REQUIRE_TLS/);
  });

  it('rejects the default noreply sender', () => {
    expect(() => schema.parse({ ...base, MAIL_DEFAULT_EMAIL: 'noreply@example.com' })).toThrow(
      /MAIL_DEFAULT_EMAIL/,
    );
  });
});

describe('parseEnvOrThrow', () => {
  it('throws a labeled, formatted error on failure', () => {
    const schema = z.object({ REQUIRED: z.string() });
    expect(() => parseEnvOrThrow(schema, {}, 'Worker environment')).toThrow(
      /Worker environment validation failed/,
    );
  });

  it('strips empty-string env values before validation', () => {
    const schema = z.object({ OPTIONAL: z.string().optional().default('fallback') });
    expect(parseEnvOrThrow(schema, { OPTIONAL: '' }, 'Test').OPTIONAL).toBe('fallback');
  });
});
