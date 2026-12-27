import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainException, STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { VerifyUploadCommand } from './application/commands/verify-upload';
import { MALWARE_SCAN_OUTCOME } from './domain/malware-scan-outcome';
import { MALWARE_SCANNER_PORT, type MalwareScannerPort } from './domain/ports/malware-scanner.port';
import { STORED_FILE_STATUS } from './domain/stored-file-status';
import { BUCKET, InMemoryObjectStorage } from './testing/in-memory-object-storage';
import { fileRow, JPEG, PNG, type StoredFileRow } from './testing/stored-file-rows';
import { UploadVerificationModule } from './upload.module';

const { VERIFYING, READY, REJECTED } = STORED_FILE_STATUS;
const ORG = generateId();
const OTHER_ORG = generateId();

describe('upload verification', () => {
  let harness: ModuleHarness<PrismaService>;
  const storage = new InMemoryObjectStorage();
  const scan = vi.fn<MalwareScannerPort['scan']>();

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [UploadVerificationModule],
      prisma: PrismaService,
      role: 'worker',
      overrides: [
        { provide: STORAGE_PORT, useValue: storage },
        { provide: MALWARE_SCANNER_PORT, useValue: { scan } },
      ],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    scan.mockReset().mockResolvedValue('clean');
    storage.clear();
    await harness.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function seed(values: Partial<StoredFileRow> = {}, body = PNG): Promise<StoredFileRow> {
    const file = fileRow({
      organizationId: ORG,
      status: VERIFYING,
      ...values,
    });
    await harness.owner.db.orm.public.StoredFile.create(file);
    storage.put(file.key, body);
    return file;
  }
  const verify = (key: string, { finalAttempt = false, organizationId = ORG } = {}) =>
    harness.inOrganization(organizationId, () =>
      harness.execute(
        new VerifyUploadCommand({
          key,
          declaredContentType: 'image/png',
          bucket: BUCKET,
          finalAttempt,
        }),
      ),
    );
  const storedFile = (id: string) =>
    harness.owner.db.orm.public.StoredFile.where({ id }).firstOrThrow();

  it.each([
    { verdict: 'clean', scanOutcome: MALWARE_SCAN_OUTCOME.CLEAN },
    { verdict: 'unscannable', scanOutcome: MALWARE_SCAN_OUTCOME.SKIPPED_TOO_LARGE },
  ] as const)('publishes a file that is $verdict', async ({ verdict, scanOutcome }) => {
    scan.mockResolvedValue(verdict);
    const other = await seed();
    const { id, key } = await seed();

    await expect(verify(key)).resolves.toBe('verified');

    expect(await storedFile(id)).toMatchObject({
      status: READY,
      scanOutcome,
      failureReason: null,
      verifiedAt: expect.any(Date),
    });
    expect(await storedFile(other.id)).toMatchObject({ status: VERIFYING, verifiedAt: null });
    expect(storage.keys()).toEqual([key, other.key].sort());
    expect(storage.openStreams).toBe(0);
  });

  it('gives the scanner the content and its size', async () => {
    const { key } = await seed();
    const scanned: Buffer[] = [];
    scan.mockImplementation(async (content) => {
      scanned.push(await buffer(Readable.from(content)));
      return 'clean';
    });

    await verify(key);

    expect(scanned).toEqual([PNG]);
    expect(scan).toHaveBeenCalledWith(expect.anything(), { sizeBytes: PNG.length });
  });

  it.each([
    { verdict: 'infected', finalAttempt: false, failureReason: 'Malware scan rejected the object' },
    {
      verdict: 'incomplete',
      finalAttempt: false,
      failureReason: 'Malware scan could not inspect the whole object',
    },
    {
      verdict: 'timed_out',
      finalAttempt: true,
      failureReason: 'Malware scan ran out of time on the last attempt',
    },
  ] as const)('rejects and deletes a file that is $verdict', async (refused) => {
    scan.mockResolvedValue(refused.verdict);
    const { id, key } = await seed();

    await expect(verify(key, refused)).resolves.toBe('rejected');

    expect(await storedFile(id)).toMatchObject({
      status: REJECTED,
      failureReason: refused.failureReason,
      scanOutcome: null,
    });
    expect(storage.keys()).toEqual([]);
    expect(storage.openStreams).toBe(0);
  });

  it.each([
    { signature: 'a different', body: JPEG, failureReason: 'upload_magic_bytes_mismatch' },
    {
      signature: 'an unknown',
      body: Buffer.from('x'),
      failureReason: 'upload_magic_bytes_unknown',
    },
  ])('rejects a file with $signature signature without a scan', async (refused) => {
    const { id, key } = await seed({}, refused.body);

    await expect(verify(key)).resolves.toBe('rejected');

    expect(await storedFile(id)).toMatchObject({
      status: REJECTED,
      failureReason: refused.failureReason,
    });
    expect(storage.keys()).toEqual([]);
    expect(scan).not.toHaveBeenCalled();
  });

  describe('fails the job and keeps the file', () => {
    async function expectKept({ id, key }: StoredFileRow): Promise<void> {
      expect(await storedFile(id)).toMatchObject({ status: VERIFYING, failureReason: null });
      expect(storage.keys()).toEqual([key]);
      expect(storage.openStreams).toBe(0);
    }

    it('when the scan runs out of time before the last attempt', async () => {
      scan.mockResolvedValue('timed_out');
      const file = await seed();

      await expect(verify(file.key)).rejects.toMatchObject({
        kind: 'unavailable',
        permanent: false,
        violations: [{ code: 'malware_scan_timed_out' }],
      });
      await expectKept(file);
    });

    it('when the scanner is not available, also on the last attempt', async () => {
      scan.mockRejectedValue(new Error('connection refused'));
      const file = await seed();

      await expect(verify(file.key, { finalAttempt: true })).rejects.toThrow('connection refused');
      await expectKept(file);
    });

    it.each(['readRange', 'readStream'] as const)(
      'when the storage is not available for %s, also on the last attempt',
      async (read) => {
        const outage = new DomainException({
          kind: 'unavailable',
          code: ERROR_CODES.STORAGE_READ_FAILED,
          violations: [],
        });
        vi.spyOn(storage, read).mockRejectedValue(outage);
        const file = await seed();

        await expect(verify(file.key, { finalAttempt: true })).rejects.toBe(outage);
        await expectKept(file);
      },
    );
  });

  it('completes the deletion in the next attempt', async () => {
    const { key } = await seed({}, JPEG);
    vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(verify(key)).rejects.toThrow('storage unavailable');
    expect(storage.keys()).toEqual([key]);

    await expect(verify(key)).resolves.toBe('rejected');
    expect(storage.keys()).toEqual([]);
  });

  it('rejects an infected file that was deleted during the scan', async () => {
    scan.mockResolvedValue('infected');
    const { id, key } = await seed({ deletedAt: new Date() });

    await expect(verify(key)).resolves.toBe('rejected');
    expect(await storedFile(id)).toMatchObject({ status: REJECTED });
    expect(storage.keys()).toEqual([]);
  });

  describe('skips', () => {
    it.each([
      { file: 'a file that is published', values: { status: READY }, body: PNG },
      { file: 'a published file with a wrong signature', values: { status: READY }, body: JPEG },
      { file: 'a clean file that is deleted', values: { deletedAt: new Date() }, body: PNG },
      { file: 'a file of another organization', values: { organizationId: OTHER_ORG }, body: JPEG },
    ])('$file', async ({ values, body }) => {
      const rejected = await seed({ status: REJECTED });
      const { id, key } = await seed(values, body);
      const before = await storedFile(id);

      await expect(verify(key)).resolves.toBe('skipped');
      expect(await storedFile(id)).toEqual(before);
      expect(storage.keys()).toEqual([key, rejected.key].sort());
    });

    it('an object without a file', async () => {
      const key = storage.put('files/unknown.png', JPEG);

      await expect(verify(key)).resolves.toBe('skipped');
      expect(storage.keys()).toEqual([key]);
    });
  });

  it('refuses to run without an organization', async () => {
    const { key } = await seed();

    await expect(
      harness.execute(
        new VerifyUploadCommand({ key, declaredContentType: 'image/png', bucket: BUCKET }),
      ),
    ).rejects.toMatchObject({ code: 'organization_context_required' });
  });
});
