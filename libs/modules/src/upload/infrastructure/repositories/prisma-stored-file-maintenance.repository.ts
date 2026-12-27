import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { param } from '@prisma/orm-postgres/runtime';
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

const timestamp = (at: Date) => param(at, { codecId: 'pg/timestamptz-date@1' });
const CLEANUP_FAILURE_REASON = 'Lifecycle cleanup';

@Injectable()
export class PrismaStoredFileMaintenanceRepository implements StoredFileMaintenanceRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findStale(scan: StaleFileScan): Promise<ReclaimableFile[]> {
    const { status, visibility, before, after, limit } = scan;
    const files = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.StoredFile.where({ status })
          .select('id', 'key', 'bucket', 'status', 'updatedAt')
          .where((row) => row.updatedAt.lt(before))
          .where((row) => row.updatedAt.gte(after.at))
          .with((query) => visibility === 'live' && query.where({ deletedAt: null }))
          .orderBy([(row) => row.updatedAt.asc(), (row) => row.id.asc()])
          .cursor({ updatedAt: after.at, id: after.id })
          .limit(limit)
          .all(),
      { readOnly: false },
    );
    return files as ReclaimableFile[];
  }

  // `stored_files.userId` intentionally has no FK (see schema comment) so the scheduler can still
  // see and delete S3 objects after the owning user row is hard-deleted. Detecting those orphans
  // requires an anti-join over the whole table, which can't use the (status, updatedAt) index —
  // so unlike `findStale()` above this runs once daily rather than hourly, trading a longer
  // worst-case window before a dangling S3 object is reclaimed (non-urgent — storage cost only,
  // no correctness impact) for 24x less scan work.
  async findWithoutUser({ before, after, limit }: FileScan): Promise<ReclaimableFile[]> {
    const files = await this.prisma.runTenantScoped(
      (client) => {
        const { id, key, bucket, status, updatedAt } = client.sql.public.stored_files.columns;
        return client.query(
          client.raw.sql`
        SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
          FROM stored_files sf
          LEFT JOIN users u ON u.id = sf."userId"
         WHERE u.id IS NULL AND sf."updatedAt" < ${timestamp(before)}
           AND (sf."updatedAt", sf.id) > (${timestamp(after.at)}, ${after.id}::uuid)
         ORDER BY sf."updatedAt", sf.id
         LIMIT ${limit}`
            .returnsRow({ id, key, bucket, status, updatedAt })
            .build(),
        );
      },
      { readOnly: false },
    );
    return files as ReclaimableFile[];
  }

  async findWithoutOrganization({ before, after, limit }: FileScan): Promise<ReclaimableFile[]> {
    const files = await this.prisma.runTenantScoped(
      (client) => {
        const { id, key, bucket, status, updatedAt } = client.sql.public.stored_files.columns;
        return client.query(
          client.raw.sql`
        SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
          FROM stored_files sf
          LEFT JOIN organizations o ON o.id = sf."organizationId"
         WHERE o.id IS NULL AND sf."updatedAt" < ${timestamp(before)}
           AND (sf."updatedAt", sf.id) > (${timestamp(after.at)}, ${after.id}::uuid)
         ORDER BY sf."updatedAt", sf.id
         LIMIT ${limit}`
            .returnsRow({ id, key, bucket, status, updatedAt })
            .build(),
        );
      },
      { readOnly: false },
    );
    return files as ReclaimableFile[];
  }

  async findDeleted({ before, after, limit }: FileScan): Promise<DeletedFile[]> {
    const files = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.StoredFile.where((row) => row.deletedAt.lt(before))
          .select('id', 'key', 'bucket', 'deletedAt')
          .where((row) => row.deletedAt.gte(after.at))
          .orderBy([(row) => row.deletedAt.asc(), (row) => row.id.asc()])
          .cursor({ deletedAt: after.at, id: after.id })
          .limit(limit)
          .all(),
      { readOnly: false },
    );
    return files as DeletedFile[];
  }

  findAwaitingVerification({ before, after, limit }: FileScan): Promise<UnverifiedFile[]> {
    return this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.StoredFile.where({ status: STORED_FILE_STATUS.VERIFYING, deletedAt: null })
          .select('id', 'organizationId', 'key', 'bucket', 'contentType', 'updatedAt')
          .where((row) => row.updatedAt.lt(before))
          .where((row) => row.updatedAt.gte(after.at))
          .orderBy([(row) => row.updatedAt.asc(), (row) => row.id.asc()])
          .cursor({ updatedAt: after.at, id: after.id })
          .limit(limit)
          .all(),
      { readOnly: false },
    );
  }

  async claim(file: ReclaimableFile, visibility: FileVisibility): Promise<boolean> {
    const { id, status, updatedAt } = file;
    const claimed = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.StoredFile.where({ id, status, updatedAt })
          .with((query) => visibility === 'live' && query.where({ deletedAt: null }))
          .updateAndCount({
            status: STORED_FILE_STATUS.REJECTED,
            ...(status !== STORED_FILE_STATUS.REJECTED && {
              failureReason: CLEANUP_FAILURE_REASON,
            }),
          }),
      { readOnly: false },
    );
    return claimed > 0;
  }

  async remove(id: string): Promise<void> {
    await this.prisma.runTenantScoped(
      (client) => client.orm.public.StoredFile.where({ id }).deleteAndCount(),
      { readOnly: false },
    );
  }
}
