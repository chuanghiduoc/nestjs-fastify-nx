import { all } from '@prisma/orm-postgres/orm-client';
import { Readable } from 'node:stream';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainException, STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId, QUEUE_NAMES, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { ConfirmUploadCommand } from './application/commands/confirm-upload';
import { DeleteUploadCommand } from './application/commands/delete-upload';
import { PresignUploadCommand } from './application/commands/presign-upload';
import { UploadFilesCommand, type MultipartUploadFile } from './application/commands/upload-files';
import {
  UPLOAD_VERIFICATION_DISPATCHER,
  type UploadVerificationRequest,
} from './application/ports/upload-verification.dispatcher';
import { GetUploadQuery } from './application/queries/get-upload';
import { UPLOAD_LIMITS, type UploadLimits } from './application/upload-limits';
import { fileDeletedPayloadSchema } from './contract';
import { MALWARE_SCAN_OUTCOME } from './domain/malware-scan-outcome';
import { STORED_FILE_STATUS } from './domain/stored-file-status';
import { BUCKET, InMemoryObjectStorage } from './testing/in-memory-object-storage';
import { fileRow, JPEG, PNG, type StoredFileRow } from './testing/stored-file-rows';
import { UploadModule } from './upload.module';

const { FINALIZING, VERIFYING, READY, REJECTED } = STORED_FILE_STATUS;
const ORG = generateId();
const OTHER_ORG = generateId();
const USER = generateId();
const ADMIN = generateId();
const VIEWER = generateId();
const FILE_NAME = `${generateId()}.png`;
const SOURCE_KEY = `uploads/${USER}/${ORG}/${FILE_NAME}`;
const MAX_FILE_BYTES = 64;
const LIMITS: UploadLimits = {
  bucket: BUCKET,
  malwareScanEnabled: false,
  maxFileBytes: MAX_FILE_BYTES,
  maxOrganizationBytes: 10 * MAX_FILE_BYTES,
  presignExpiresSeconds: 300,
  magicByteCount: 16,
};
const COMMIT_FAILED = 'Failed to finalize upload';

function pngOf(size: number): Buffer {
  return Buffer.concat([PNG, Buffer.alloc(size)]).subarray(0, size);
}

describe('upload', () => {
  let harness: ModuleHarness<PrismaService>;
  const storage = new InMemoryObjectStorage();
  const limits = { ...LIMITS };
  const dispatched: UploadVerificationRequest[] = [];
  const verification = {
    dispatch: async (request: UploadVerificationRequest) => void dispatched.push(request),
  };

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, UploadModule],
      prisma: PrismaService,
      overrides: [
        { provide: STORAGE_PORT, useValue: storage },
        { provide: UPLOAD_LIMITS, useValue: limits },
        { provide: UPLOAD_VERIFICATION_DISPATCHER, useValue: verification },
        { provide: getQueueToken(QUEUE_NAMES.UPLOAD_VERIFICATION), useValue: {} },
      ],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    Object.assign(limits, LIMITS);
    dispatched.length = 0;
    storage.clear();
    await harness.reset();
    await seedMembers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function seedMembers(): Promise<void> {
    const { db } = harness.owner;
    const members = [
      { userId: USER, role: SYSTEM_ROLES.MEMBER },
      { userId: ADMIN, role: SYSTEM_ROLES.ADMIN },
      { userId: VIEWER, role: SYSTEM_ROLES.VIEWER },
    ];
    await db.orm.public.Organization.createAll([
      { id: ORG, name: 'First', slug: 'first' },
      { id: OTHER_ORG, name: 'Second', slug: 'second' },
    ]);
    await db.orm.public.User.createAll(
      members.map(({ userId }) => ({
        id: userId,
        email: `${userId}@test.local`,
        name: 'Member',
        updatedAt: new Date(),
      })),
    );
    await db.orm.public.Member.createAll(
      members.map((member) => ({ organizationId: ORG, ...member })),
    );
  }

  async function seed(values: Partial<StoredFileRow> = {}): Promise<StoredFileRow> {
    const file = fileRow({ organizationId: ORG, userId: USER, ...values });
    await harness.owner.db.orm.public.StoredFile.create(file);
    return file;
  }
  const change = (id: string, data: { status?: string; deletedAt?: Date }) =>
    harness.owner.db.orm.public.StoredFile.where({ id }).updateFirst(data);
  const storedFile = (id: string) =>
    harness.owner.db.orm.public.StoredFile.where({ id }).firstOrThrow();
  const storedFiles = () =>
    harness.owner.db.orm.public.StoredFile.orderBy((row) => row.id.asc()).all();
  const confirm = (sourceKey = SOURCE_KEY, organizationId = ORG) =>
    harness.inOrganization(organizationId, () =>
      harness.execute(new ConfirmUploadCommand(organizationId, USER, sourceKey, 'request-1')),
    );

  describe('presign', () => {
    const presign = (contentType: string) =>
      harness.execute(new PresignUploadCommand(ORG, USER, contentType));

    it('issues a key of the caller and the organization with the configured limits', async () => {
      const request = vi.spyOn(storage, 'presignUpload');

      const { key } = await presign('image/png');

      expect(key).toMatch(new RegExp(`^uploads/${USER}/${ORG}/[0-9a-f-]{36}\\.png$`));
      expect(request).toHaveBeenCalledWith(key, {
        contentType: 'image/png',
        maxBytes: MAX_FILE_BYTES,
        expiresInSeconds: 300,
      });
    });

    it('refuses a file type that is not allowed', async () => {
      await expect(presign('application/x-msdownload')).rejects.toMatchObject({
        kind: 'validation',
        code: 'upload_mime_not_allowed',
      });
    });
  });

  describe('confirm', () => {
    it.each([
      { owner: 'another user', key: `uploads/${ADMIN}/${ORG}/${FILE_NAME}` },
      { owner: 'another organization', key: `uploads/${USER}/${OTHER_ORG}/${FILE_NAME}` },
      { owner: 'no organization', key: `uploads/${USER}/${FILE_NAME}` },
      { owner: 'a nested folder', key: `uploads/${USER}/${ORG}/nested/${FILE_NAME}` },
      { owner: 'published files', key: `files/${USER}/${ORG}/${FILE_NAME}` },
    ])('answers not_found for a key of $owner and does not read it', async ({ key }) => {
      storage.put(key, PNG);
      const head = vi.spyOn(storage, 'head');

      await expect(confirm(key)).rejects.toMatchObject({ kind: 'not_found' });
      expect(head).not.toHaveBeenCalled();
    });

    it('answers not_found when nothing was uploaded', async () => {
      await expect(confirm()).rejects.toMatchObject({ kind: 'not_found' });
      expect(await storedFiles()).toEqual([]);
    });

    it('publishes the file under a new key', async () => {
      storage.put(SOURCE_KEY, PNG);

      const file = await confirm();

      expect(file).toMatchObject({
        key: `files/${USER}/${file.id}.png`,
        bucket: BUCKET,
        size: PNG.length,
        status: READY,
        url: `https://storage.test/${file.key}`,
      });
      expect(await storedFile(file.id)).toMatchObject({
        organizationId: ORG,
        userId: USER,
        sourceKey: SOURCE_KEY,
        key: file.key,
        contentType: 'image/png',
        size: PNG.length,
        etag: (await storage.head(SOURCE_KEY))?.etag,
        status: READY,
      });
      expect(storage.keys()).toContain(file.key);
      expect(dispatched).toEqual([]);
    });

    it('waits for the malware scan before it gives a URL', async () => {
      limits.malwareScanEnabled = true;
      storage.put(SOURCE_KEY, PNG);

      const file = await confirm();

      expect(file).toMatchObject({ status: VERIFYING, url: undefined });
      expect(await storedFile(file.id)).toMatchObject({ status: VERIFYING });
      expect(dispatched).toEqual([
        {
          organizationId: ORG,
          key: file.key,
          bucket: BUCKET,
          declaredContentType: 'image/png',
          correlationId: 'request-1',
        },
      ]);
    });

    it('leaves the check of the signature to the malware scan', async () => {
      limits.malwareScanEnabled = true;
      storage.put(SOURCE_KEY, JPEG, { contentType: 'image/png' });

      await expect(confirm()).resolves.toMatchObject({ status: VERIFYING });
    });

    it('accepts the file when the queue is not available', async () => {
      limits.malwareScanEnabled = true;
      storage.put(SOURCE_KEY, PNG);
      vi.spyOn(verification, 'dispatch').mockRejectedValue(new Error('queue unavailable'));

      await expect(confirm()).resolves.toMatchObject({ status: VERIFYING });
    });

    it('publishes without a URL when the URL cannot be signed', async () => {
      storage.put(SOURCE_KEY, PNG);
      vi.spyOn(storage, 'getSignedUrl').mockRejectedValue(new Error('signer unavailable'));

      const file = await confirm();

      expect(file).toMatchObject({ status: READY, url: undefined });
    });

    describe('of a staged object that breaks a rule', () => {
      const refused = [
        { rule: 'type', body: PNG, contentType: 'text/html', code: 'upload_mime_not_allowed' },
        { rule: 'maximum size', body: pngOf(65), code: 'upload_size_out_of_range' },
        { rule: 'minimum size', body: pngOf(0), code: 'upload_size_out_of_range' },
      ];

      it.each(refused)('deletes it: $rule', async ({ body, contentType = 'image/png', code }) => {
        storage.put(SOURCE_KEY, body, { contentType });

        await expect(confirm()).rejects.toMatchObject({ kind: 'validation', code });
        expect(storage.keys()).toEqual([]);
        expect(await storedFiles()).toEqual([]);
      });

      it('accepts the maximum size', async () => {
        storage.put(SOURCE_KEY, pngOf(MAX_FILE_BYTES));

        await expect(confirm()).resolves.toMatchObject({ size: MAX_FILE_BYTES });
      });

      it('reports the broken rule when the object cannot be deleted', async () => {
        storage.put(SOURCE_KEY, pngOf(0));
        vi.spyOn(storage, 'delete').mockRejectedValue(new Error('storage unavailable'));

        await expect(confirm()).rejects.toMatchObject({ code: 'upload_size_out_of_range' });
      });

      it.each([
        { signature: 'a different', body: JPEG, code: 'upload_magic_bytes_mismatch' },
        { signature: 'an unknown', body: Buffer.from('text'), code: 'upload_magic_bytes_unknown' },
      ])('rejects the file with $signature signature', async ({ body, code }) => {
        storage.put(SOURCE_KEY, body);

        await expect(confirm()).rejects.toMatchObject({ code });
        expect(storage.keys()).toEqual([SOURCE_KEY]);
        expect(await storedFiles()).toMatchObject([{ status: REJECTED }]);
        await expect(confirm()).rejects.toMatchObject({ kind: 'not_found' });
      });

      it('keeps the object when another request published the file first', async () => {
        storage.put(SOURCE_KEY, PNG);
        vi.spyOn(storage, 'readRange').mockImplementationOnce(async () => {
          await harness.owner.db.orm.public.StoredFile.where(all()).updateAndCount({
            status: READY,
          });
          return JPEG;
        });

        await expect(confirm()).rejects.toMatchObject({ code: 'upload_magic_bytes_mismatch' });
        expect(storage.keys()).toHaveLength(2);
      });
    });

    it('continues with the same key after the storage was not available', async () => {
      storage.put(SOURCE_KEY, PNG);
      const outage = new DomainException({
        kind: 'unavailable',
        code: ERROR_CODES.STORAGE_READ_FAILED,
        violations: [],
      });
      vi.spyOn(storage, 'readRange').mockRejectedValueOnce(outage);

      await expect(confirm()).rejects.toBe(outage);
      const [reserved] = await storedFiles();

      expect(reserved).toMatchObject({ status: FINALIZING });
      expect(storage.keys()).toEqual([reserved.key, SOURCE_KEY].sort());
      await expect(confirm()).resolves.toMatchObject({ id: reserved.id, status: READY });
    });

    describe('when the copy fails', () => {
      beforeEach(() => {
        storage.put(SOURCE_KEY, PNG);
      });

      it('keeps the reservation', async () => {
        vi.spyOn(storage, 'finalize').mockRejectedValue(new Error('storage unavailable'));

        await expect(confirm()).rejects.toThrow(COMMIT_FAILED);
        expect(await storedFiles()).toMatchObject([{ status: FINALIZING }]);
      });

      it('publishes the file if only the answer was lost', async () => {
        const { finalize } = storage;
        vi.spyOn(storage, 'finalize').mockImplementationOnce(async (...copy) => {
          await finalize.apply(storage, copy);
          throw new Error('timeout');
        });

        await expect(confirm()).resolves.toMatchObject({ status: READY });
      });

      it('keeps the reservation if the result cannot be read', async () => {
        const head = vi.spyOn(storage, 'head');
        vi.spyOn(storage, 'finalize').mockImplementationOnce(async () => {
          head.mockRejectedValueOnce(new Error('timeout'));
          throw new Error('timeout');
        });

        await expect(confirm()).rejects.toThrow(COMMIT_FAILED);
        expect(await storedFiles()).toMatchObject([{ status: FINALIZING }]);
      });

      it.each([
        { difference: 'size', body: pngOf(9), contentType: 'image/png' },
        { difference: 'type', body: PNG, contentType: 'image/gif' },
      ])('does not publish an object with a different $difference', async (object) => {
        vi.spyOn(storage, 'finalize').mockImplementationOnce(async (_source, key) => {
          storage.put(key, object.body, object);
          throw new Error('timeout');
        });

        await expect(confirm()).rejects.toThrow(COMMIT_FAILED);
        expect(await storedFiles()).toMatchObject([{ status: FINALIZING }]);
      });
    });

    describe('when the file changes during the copy', () => {
      const changeDuringCopy = (data: { status?: string; deletedAt?: Date }) => {
        const { finalize } = storage;
        vi.spyOn(storage, 'finalize').mockImplementationOnce(async (...copy) => {
          await harness.owner.db.orm.public.StoredFile.where(all()).updateAndCount(data);
          await finalize.apply(storage, copy);
        });
      };

      beforeEach(() => {
        limits.malwareScanEnabled = true;
        storage.put(SOURCE_KEY, PNG);
      });

      it('returns the file that another request published', async () => {
        changeDuringCopy({ status: READY });

        await expect(confirm()).resolves.toMatchObject({ status: READY, url: expect.any(String) });
        expect(dispatched).toEqual([]);
      });

      it.each([
        { change: 'deleted', data: { deletedAt: new Date() } },
        { change: 'rejected', data: { status: REJECTED } },
      ])('fails if the file was $change', async ({ data }) => {
        changeDuringCopy(data);

        await expect(confirm()).rejects.toThrow(COMMIT_FAILED);
        expect(dispatched).toEqual([]);
      });
    });

    describe('again', () => {
      it('returns the published file and does not copy it again', async () => {
        storage.put(SOURCE_KEY, PNG);
        const first = await confirm();
        await storage.delete(SOURCE_KEY);

        await expect(confirm()).resolves.toEqual(first);
        expect(await storedFiles()).toHaveLength(1);
      });

      it('asks again for the scan of a file that waits', async () => {
        const file = await seed({ sourceKey: SOURCE_KEY, status: VERIFYING });

        await expect(confirm()).resolves.toMatchObject({ id: file.id, status: VERIFYING });
        expect(dispatched).toMatchObject([{ key: file.key }]);
      });

      it.each([
        { file: 'a rejected file', values: { status: REJECTED } },
        { file: 'a deleted file', values: { deletedAt: new Date() } },
        { file: 'a file of another user', values: { userId: ADMIN } },
        { file: 'a file of another organization', values: { organizationId: OTHER_ORG } },
      ])('answers not_found for the key of $file', async ({ values }) => {
        storage.put(SOURCE_KEY, PNG);
        await seed({ sourceKey: SOURCE_KEY, ...values });

        await expect(confirm()).rejects.toMatchObject({ kind: 'not_found' });
        expect(storage.keys()).toEqual([SOURCE_KEY]);
      });

      it('returns the file of a request that reserved the key first', async () => {
        storage.put(SOURCE_KEY, PNG);
        const data = fileRow({ organizationId: ORG, userId: USER, sourceKey: SOURCE_KEY });

        const outcome = harness.loseRaceTo(
          () => harness.owner.writeTarget().orm.public.StoredFile.create(data),
          () => confirm(),
        );

        await expect(outcome).resolves.toMatchObject({ id: data.id });
        expect(storage.keys()).toEqual([SOURCE_KEY]);
      });
    });

    describe('of a reservation without a result', () => {
      const reserve = async (values: Partial<StoredFileRow> = {}) =>
        seed({ sourceKey: SOURCE_KEY, status: FINALIZING, ...values });
      const stagedEtag = async () => (await storage.head(SOURCE_KEY))?.etag;

      it('publishes the object that was copied before', async () => {
        const { id, key } = await reserve();
        storage.put(key, PNG);

        await expect(confirm()).resolves.toMatchObject({ id, status: READY });
      });

      it('does not publish an object that does not match the reservation', async () => {
        const { id, key } = await reserve();
        storage.put(key, pngOf(9));

        await expect(confirm()).rejects.toThrow(COMMIT_FAILED);
        expect(await storedFile(id)).toMatchObject({ status: FINALIZING });
      });

      it('copies the same staged object to the reserved key', async () => {
        storage.put(SOURCE_KEY, PNG);
        const { id, key } = await reserve({ etag: await stagedEtag() });

        await expect(confirm()).resolves.toMatchObject({ id, key, status: READY });
        expect(storage.keys()).toContain(key);
      });

      it('asks the client to start again when the staged object was replaced', async () => {
        storage.put(SOURCE_KEY, PNG);
        const { key } = await reserve({ etag: 'etag-of-the-first-object' });

        await expect(confirm()).rejects.toMatchObject({
          kind: 'conflict',
          code: 'upload_source_changed',
          permanent: true,
        });
        expect(storage.keys()).not.toContain(key);
      });

      it('answers a conflict that can be retried when no object exists yet', async () => {
        await reserve();

        await expect(confirm()).rejects.toMatchObject({
          kind: 'conflict',
          code: 'upload_in_progress',
          permanent: false,
        });
      });

      it('answers a conflict that can be retried when another request takes it', async () => {
        storage.put(SOURCE_KEY, PNG);
        const { id, key } = await reserve({ etag: await stagedEtag() });
        const { head } = storage;
        vi.spyOn(storage, 'head').mockImplementation(async (requested) => {
          if (requested === SOURCE_KEY) await change(id, { status: READY });
          return head.call(storage, requested);
        });

        await expect(confirm()).rejects.toMatchObject({ code: 'upload_in_progress' });
        expect(storage.keys()).not.toContain(key);
      });
    });
  });

  describe('upload through the backend', () => {
    const file = (values: Partial<MultipartUploadFile> = {}): MultipartUploadFile => ({
      open: () => Readable.from([PNG]),
      contentType: 'image/png',
      size: PNG.length,
      digest: 'digest',
      ...values,
    });
    const upload = (
      files: readonly MultipartUploadFile[],
      { signal = new AbortController().signal, organizationId = ORG } = {},
    ) =>
      harness.inOrganization(organizationId, () =>
        harness.execute(
          new UploadFilesCommand({
            organizationId,
            userId: USER,
            files,
            signal,
            correlationId: 'request-1',
          }),
        ),
      );

    it.each([
      { scan: false, status: READY },
      { scan: true, status: VERIFYING },
    ])('publishes all files as $status after the last upload', async ({ scan, status }) => {
      limits.malwareScanEnabled = scan;
      const { uploadStream } = storage;
      const statuses: string[] = [];
      vi.spyOn(storage, 'uploadStream').mockImplementation(async (...object) => {
        statuses.push(...(await storedFiles()).map((row) => row.status));
        return uploadStream.apply(storage, object);
      });

      const results = await upload([file({ digest: 'first' }), file({ digest: 'second' })]);

      expect(statuses).toEqual([FINALIZING, FINALIZING, FINALIZING, FINALIZING]);
      const rows = await Promise.all(results.map(({ id }) => storedFile(id)));
      expect(rows).toMatchObject(
        ['first', 'second'].map((etag, index) => ({
          organizationId: ORG,
          userId: USER,
          key: `files/${USER}/${results[index].id}.png`,
          contentType: 'image/png',
          size: PNG.length,
          etag,
          status,
        })),
      );
      expect(storage.keys()).toEqual(rows.map(({ key }) => key).sort());
      expect(results).toMatchObject(rows.map(({ key }) => ({ key, status, url: undefined })));
      expect(dispatched.map(({ key, correlationId }) => ({ key, correlationId }))).toEqual(
        scan ? rows.map(({ key }) => ({ key, correlationId: 'request-1' })) : [],
      );
    });

    it('refuses a file type that is not allowed and uploads nothing', async () => {
      await expect(upload([file(), file({ contentType: 'text/html' })])).rejects.toMatchObject({
        code: 'upload_mime_not_allowed',
      });
      expect(storage.keys()).toEqual([]);
      expect(await storedFiles()).toEqual([]);
    });

    it('refuses an empty batch', async () => {
      await expect(upload([])).rejects.toThrow('empty upload batch');
    });

    it('removes every object and row when one upload fails', async () => {
      const { uploadStream } = storage;
      vi.spyOn(storage, 'uploadStream')
        .mockImplementationOnce((...object) => uploadStream.apply(storage, object))
        .mockRejectedValueOnce(new Error('storage unavailable'));

      await expect(upload([file(), file()])).rejects.toThrow('storage unavailable');
      expect(storage.keys()).toEqual([]);
      expect(await storedFiles()).toEqual([]);
    });

    it('keeps the row of an object that it cannot remove', async () => {
      vi.spyOn(storage, 'uploadStream').mockRejectedValue(new Error('storage unavailable'));
      vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('storage unavailable'));

      await expect(upload([file(), file()])).rejects.toThrow('storage unavailable');
      expect(await storedFiles()).toMatchObject([{ status: FINALIZING }]);
    });

    it.each([
      { moment: 'before the first file', abortAt: 0 },
      { moment: 'between two files', abortAt: 1 },
      { moment: 'during the last file', abortAt: 2 },
    ])('leaves nothing when the client cancels $moment', async ({ abortAt }) => {
      const controller = new AbortController();
      const { uploadStream } = storage;
      let uploads = 0;
      vi.spyOn(storage, 'uploadStream').mockImplementation(async (...object) => {
        const stored = await uploadStream.apply(storage, object);
        uploads += 1;
        if (uploads === abortAt) controller.abort();
        return stored;
      });
      if (abortAt === 0) controller.abort();

      await expect(upload([file(), file()], controller)).rejects.toThrow('aborted');
      expect(uploads).toBe(abortAt);
      expect(storage.keys()).toEqual([]);
      expect(await storedFiles()).toEqual([]);
    });

    it('publishes no file of a batch that changed, and keeps the objects', async () => {
      const { uploadStream } = storage;
      vi.spyOn(storage, 'uploadStream').mockImplementationOnce(async (...object) => {
        const [first] = await storedFiles();
        await change(first.id, { deletedAt: new Date() });
        return uploadStream.apply(storage, object);
      });

      await expect(upload([file(), file()])).rejects.toThrow('changed before publication');
      expect((await storedFiles()).map(({ status }) => status)).toEqual([FINALIZING, FINALIZING]);
      expect(storage.keys()).toHaveLength(2);
    });

    describe('with a storage limit', () => {
      const refusalOf = (work: Promise<unknown>) =>
        work.then(
          () => 'accepted',
          (error: { code?: string }) => error.code,
        );

      it('holds when files arrive at the same time', async () => {
        limits.maxOrganizationBytes = 5 * PNG.length;
        const sources = Array.from(
          { length: 5 },
          () => `uploads/${USER}/${ORG}/${generateId()}.png`,
        );
        for (const source of sources) storage.put(source, PNG);

        const outcomes = await Promise.all(
          sources.flatMap((source) => [refusalOf(confirm(source)), refusalOf(upload([file()]))]),
        );

        expect(outcomes.sort()).toEqual([
          ...Array<string>(5).fill('accepted'),
          ...Array<string>(5).fill('organization_storage_full'),
        ]);
        const other = upload([file()], { organizationId: OTHER_ORG });
        expect(await refusalOf(other)).toBe('accepted');
      });

      it('counts a deleted file and no rejected file', async () => {
        limits.maxOrganizationBytes = PNG.length;
        const { id } = await seed({ deletedAt: new Date() });

        expect(await refusalOf(upload([file()]))).toBe('organization_storage_full');
        await change(id, { status: REJECTED });
        expect(await refusalOf(upload([file()]))).toBe('accepted');
        expect(await refusalOf(upload([file()]))).toBe('organization_storage_full');
      });
    });
  });

  describe('get', () => {
    const get = (fileId: string, userId = USER) =>
      harness.inOrganization(ORG, () => harness.query(new GetUploadQuery(ORG, userId, fileId)));

    it('returns a ready file with a URL', async () => {
      const { id, key } = await seed({ scanOutcome: MALWARE_SCAN_OUTCOME.CLEAN });

      expect(await get(id, VIEWER)).toEqual({
        id,
        key,
        bucket: BUCKET,
        size: PNG.length,
        status: READY,
        scanOutcome: MALWARE_SCAN_OUTCOME.CLEAN,
        url: `https://storage.test/${key}`,
      });
    });

    it('returns a file that waits for the scan without a URL or a new scan', async () => {
      const { id } = await seed({ status: VERIFYING });

      expect(await get(id)).toMatchObject({ id, status: VERIFYING, url: undefined });
      expect(dispatched).toEqual([]);
    });

    it.each([
      { file: 'a deleted file', values: { deletedAt: new Date() } },
      { file: 'a file of another organization', values: { organizationId: OTHER_ORG } },
    ])('answers not_found for $file', async ({ values }) => {
      const { id } = await seed(values);

      await expect(get(id)).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('answers not_found to a caller who is not a member', async () => {
      const { id } = await seed();

      await expect(get(id, generateId())).rejects.toMatchObject({ kind: 'not_found' });
    });
  });

  describe('delete', () => {
    const remove = (fileId: string, userId = USER) =>
      harness.inOrganization(ORG, () =>
        harness.execute(new DeleteUploadCommand(ORG, userId, fileId)),
      );

    it('hides the file and reports who deleted it', async () => {
      const { id, key } = await seed();

      await remove(id, ADMIN);

      expect((await storedFile(id)).deletedAt).toBeInstanceOf(Date);
      await expect(remove(id, ADMIN)).rejects.toMatchObject({ kind: 'not_found' });
      const reported = await harness.reportedEvents('files');
      expect(reported).toMatchObject([
        { eventType: DOMAIN_EVENTS.FILES_DELETED, aggregateId: id, organizationId: ORG },
      ]);
      expect(fileDeletedPayloadSchema.parse(reported[0].payload)).toEqual({
        userId: ADMIN,
        ownerId: USER,
        key,
      });
    });

    it('lets a viewer delete only their own file', async () => {
      const own = await seed({ userId: VIEWER });
      const other = await seed();

      await remove(own.id, VIEWER);

      await expect(remove(other.id, VIEWER)).rejects.toMatchObject({ kind: 'not_found' });
      expect((await storedFile(own.id)).deletedAt).not.toBeNull();
      expect((await storedFile(other.id)).deletedAt).toBeNull();
    });

    it('answers not_found for a file of another organization', async () => {
      const { id } = await seed({ organizationId: OTHER_ORG });

      await expect(remove(id)).rejects.toMatchObject({ kind: 'not_found' });
      expect((await storedFile(id)).deletedAt).toBeNull();
    });

    it('reports nothing when another request deletes the file first', async () => {
      const { id } = await seed();
      const deletedAt = new Date('2026-07-01');

      await harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.StoredFile.where({ id })
            .updateFirst({ deletedAt }),
        () => remove(id),
      );

      expect((await storedFile(id)).deletedAt).toEqual(deletedAt);
      expect(await harness.reportedEvents('files')).toEqual([]);
    });
  });
});
