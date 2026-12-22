import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type {
  DeletedFile,
  FileScan,
  FileVisibility,
  ReclaimableFile,
  StaleFileScan,
  StoredFileMaintenanceRepositoryPort,
  UnverifiedFile,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { STORED_FILE_STATUS } from '../../domain/stored-file-status';

const CLEANUP_FAILURE_REASON = 'Lifecycle cleanup';

@Injectable()
export class PrismaStoredFileMaintenanceRepository implements StoredFileMaintenanceRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  findStale(scan: StaleFileScan): Promise<ReclaimableFile[]> {
    const { status, visibility, before, after, limit } = scan;
    return this.prisma.runTenantScoped(
      (client) => client.$queryRaw<ReclaimableFile[]>`
        SELECT id, key, bucket, status, "updatedAt"
          FROM stored_files
         WHERE status = ${status} AND "updatedAt" < ${before}
           AND (${visibility === 'any'} OR "deletedAt" IS NULL)
           AND ("updatedAt", id) > (${after.at}, ${after.id}::uuid)
         ORDER BY "updatedAt", id
         LIMIT ${limit}`,
      { readOnly: false },
    );
  }

  // `stored_files.userId` intentionally has no FK (see schema comment) so the scheduler can still
  // see and delete S3 objects after the owning user row is hard-deleted. Detecting those orphans
  // requires an anti-join over the whole table, which can't use the (status, updatedAt) index —
  // so unlike `findStale()` above this runs once daily rather than hourly, trading a longer
  // worst-case window before a dangling S3 object is reclaimed (non-urgent — storage cost only,
  // no correctness impact) for 24x less scan work.
  findWithoutUser({ before, after, limit }: FileScan): Promise<ReclaimableFile[]> {
    return this.prisma.runTenantScoped(
      (client) => client.$queryRaw<ReclaimableFile[]>`
        SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
          FROM stored_files sf
          LEFT JOIN users u ON u.id = sf."userId"
         WHERE u.id IS NULL AND sf."updatedAt" < ${before}
           AND (sf."updatedAt", sf.id) > (${after.at}, ${after.id}::uuid)
         ORDER BY sf."updatedAt", sf.id
         LIMIT ${limit}`,
      { readOnly: false },
    );
  }

  findWithoutOrganization({ before, after, limit }: FileScan): Promise<ReclaimableFile[]> {
    return this.prisma.runTenantScoped(
      (client) => client.$queryRaw<ReclaimableFile[]>`
        SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
          FROM stored_files sf
          LEFT JOIN organizations o ON o.id = sf."organizationId"
         WHERE o.id IS NULL AND sf."updatedAt" < ${before}
           AND (sf."updatedAt", sf.id) > (${after.at}, ${after.id}::uuid)
         ORDER BY sf."updatedAt", sf.id
         LIMIT ${limit}`,
      { readOnly: false },
    );
  }

  findDeleted({ before, after, limit }: FileScan): Promise<DeletedFile[]> {
    return this.prisma.runTenantScoped(
      (client) => client.$queryRaw<DeletedFile[]>`
        SELECT id, key, bucket, "deletedAt"
          FROM stored_files
         WHERE "deletedAt" IS NOT NULL AND "deletedAt" < ${before}
           AND ("deletedAt", id) > (${after.at}, ${after.id}::uuid)
         ORDER BY "deletedAt", id
         LIMIT ${limit}`,
      { readOnly: false },
    );
  }

  findAwaitingVerification({ before, after, limit }: FileScan): Promise<UnverifiedFile[]> {
    return this.prisma.runTenantScoped(
      (client) => client.$queryRaw<UnverifiedFile[]>`
        SELECT id, "organizationId", key, bucket, "contentType", "updatedAt"
          FROM stored_files
         WHERE status = ${STORED_FILE_STATUS.VERIFYING} AND "deletedAt" IS NULL
           AND "updatedAt" < ${before}
           AND ("updatedAt", id) > (${after.at}, ${after.id}::uuid)
         ORDER BY "updatedAt", id
         LIMIT ${limit}`,
      { readOnly: false },
    );
  }

  async claim(file: ReclaimableFile, visibility: FileVisibility): Promise<boolean> {
    const { id, status, updatedAt } = file;
    const claimed = await this.prisma.runTenantScoped(
      (client) =>
        client.storedFile.updateMany({
          where: { id, status, updatedAt, ...(visibility === 'live' ? { deletedAt: null } : {}) },
          data: {
            status: STORED_FILE_STATUS.REJECTED,
            ...(status === STORED_FILE_STATUS.REJECTED
              ? {}
              : { failureReason: CLEANUP_FAILURE_REASON }),
          },
        }),
      { readOnly: false },
    );
    return claimed.count > 0;
  }

  async remove(id: string): Promise<void> {
    await this.prisma.runTenantScoped((client) => client.storedFile.deleteMany({ where: { id } }), {
      readOnly: false,
    });
  }
}
