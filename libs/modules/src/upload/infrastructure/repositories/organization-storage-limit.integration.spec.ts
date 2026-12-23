import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import type { StoredFileProps } from '../../domain/entities/stored-file.entity';
import { STORED_FILE_STATUS } from '../../domain/stored-file-status';
import { PrismaStoredFileRepository } from './prisma-stored-file.repository';

const FULL_ORGANIZATION = '019dd1a5-9235-70db-8d57-540800000001';
const OTHER_ORGANIZATION = '019dd1a5-9235-70db-8d57-540800000009';
const USER_ID = '019dd1a5-9235-70db-8d57-540800000002';
const FILE_BYTES = 1_000_000_000;
const MAX_ORGANIZATION_BYTES = 5 * FILE_BYTES;

function storedFile(organizationId: string): StoredFileProps {
  const id = generateId();
  return {
    id,
    organizationId,
    userId: USER_ID,
    sourceKey: `uploads/${USER_ID}/${id}.png`,
    key: `files/${USER_ID}/${id}.png`,
    bucket: 'uploads',
    contentType: 'image/png',
    size: FILE_BYTES,
    etag: id,
    status: STORED_FILE_STATUS.FINALIZING,
  };
}

describe('storage limit of an organization (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaStoredFileRepository;

  const inOrganization = <T>(organizationId: string, work: () => Promise<T>): Promise<T> =>
    prisma.runInOrganization(organizationId, work);

  const refusalOf = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'accepted',
      (error: { code?: string }) => error.code ?? String(error),
    );

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaStoredFileRepository(prisma, {
      maxOrganizationBytes: MAX_ORGANIZATION_BYTES,
    });
    await prisma.db.user.create({
      data: { id: USER_ID, name: 'Uploader', email: 'uploader@storage-limit.local' },
    });
    await prisma.db.organization.createMany({
      data: [
        { id: FULL_ORGANIZATION, name: 'Full', slug: 'full' },
        { id: OTHER_ORGANIZATION, name: 'Other', slug: 'other' },
      ],
    });
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  it('holds when uploads arrive together, and leaves other organizations alone', async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        refusalOf(
          inOrganization<unknown>(FULL_ORGANIZATION, () =>
            index % 2 === 0
              ? repository.create(storedFile(FULL_ORGANIZATION))
              : repository.createBatch([storedFile(FULL_ORGANIZATION)]),
          ),
        ),
      ),
    );

    expect(outcomes.sort()).toEqual([
      ...Array<string>(5).fill('accepted'),
      ...Array<string>(5).fill('organization_storage_full'),
    ]);
    const other = inOrganization(OTHER_ORGANIZATION, () =>
      repository.create(storedFile(OTHER_ORGANIZATION)),
    );
    expect(await refusalOf(other)).toBe('accepted');
  });

  it('counts a deleted file until its object is purged, and never a rejected one', async () => {
    const files = await prisma.db.storedFile.findMany({
      where: { organizationId: FULL_ORGANIZATION },
    });
    await prisma.db.storedFile.updateMany({ data: { deletedAt: new Date() } });
    const upload = () =>
      refusalOf(
        inOrganization(FULL_ORGANIZATION, () => repository.create(storedFile(FULL_ORGANIZATION))),
      );

    expect(await upload()).toBe('organization_storage_full');
    await prisma.db.storedFile.update({
      where: { id: files[0]?.id },
      data: { status: STORED_FILE_STATUS.REJECTED },
    });
    expect(await upload()).toBe('accepted');
  });
});
