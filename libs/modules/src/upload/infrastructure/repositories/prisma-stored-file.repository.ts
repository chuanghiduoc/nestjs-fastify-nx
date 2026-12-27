import { Inject, Injectable } from '@nestjs/common';
import {
  holdTransactionLock,
  isUniqueViolation,
  PrismaService,
} from '@nestjs-fastify-nx/infra/database';
import { UPLOAD_LIMITS, type UploadLimits } from '../../application/upload-limits';
import {
  organizationStorageFull,
  StoredFile,
  type StoredFileProps,
} from '../../domain/entities/stored-file.entity';
import type {
  StoredFileCreateOutcome,
  StoredFileRepositoryPort,
  StoredFileTransitionFields,
} from '../../domain/ports/stored-file-repository.port';
import {
  STORED_FILE_STATUS,
  type NextStoredFileStatus,
  type StoredFileStatus,
} from '../../domain/stored-file-status';
import type { MalwareScanOutcome } from '../../domain/malware-scan-outcome';

type StoredFileRow = Omit<StoredFileProps, 'status' | 'scanOutcome'> & {
  status: string;
  scanOutcome: string | null;
};

type StoredFileSelector = { id: string } | { key: string } | { sourceKey: string };

// Quarantining an in-flight upload must reach the row even after the owner soft-deleted it,
// otherwise the infected bytes sit in the bucket until the retention purge. Restricted to the two
// in-flight sources so no other transition can bypass the soft-delete predicate.
const REJECTABLE_FROM_STATUSES: readonly StoredFileStatus[] = [
  STORED_FILE_STATUS.FINALIZING,
  STORED_FILE_STATUS.VERIFYING,
];

function matchesSoftDeleted(from: StoredFileStatus, to: StoredFileStatus): boolean {
  return to === STORED_FILE_STATUS.REJECTED && REJECTABLE_FROM_STATUSES.includes(from);
}

@Injectable()
export class PrismaStoredFileRepository implements StoredFileRepositoryPort {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(UPLOAD_LIMITS) private readonly limits: Pick<UploadLimits, 'maxOrganizationBytes'>,
  ) {}

  private ofCaller<Filter extends object>(filter: Filter): Filter & { organizationId?: string } {
    const { organizationId } = this.prisma;
    return organizationId ? { ...filter, organizationId } : filter;
  }

  private async findOne(selector: StoredFileSelector): Promise<StoredFile | null> {
    const row = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.StoredFile.where(this.ofCaller(selector))
          .where({ deletedAt: null })
          .first(),
      { readOnly: false },
    );
    return row ? this.toDomain(row) : null;
  }

  async findBySourceKey(sourceKey: string): Promise<StoredFile | null> {
    return this.findOne({ sourceKey });
  }

  async findByKey(key: string): Promise<StoredFile | null> {
    return this.findOne({ key });
  }

  async findById(id: string): Promise<StoredFile | null> {
    return this.findOne({ id });
  }

  async create(props: StoredFileProps): Promise<StoredFileCreateOutcome> {
    try {
      await this.insertWithinLimit([props]);
      return 'created';
    } catch (err) {
      if (isUniqueViolation(err)) return 'duplicate';
      throw err;
    }
  }

  async createBatch(props: readonly StoredFileProps[]): Promise<void> {
    if (props.length === 0) throw new Error('Cannot create an empty upload batch');
    await this.insertWithinLimit(props);
  }

  private insertWithinLimit(files: readonly StoredFileProps[]): Promise<void> {
    const { maxOrganizationBytes } = this.limits;
    const organizationId = files[0]?.organizationId;
    const added = files.reduce((total, { size }) => total + size, 0);
    return this.prisma.runTenantScoped(
      async (client) => {
        await holdTransactionLock(client, `stored-file-creation:${organizationId}`);
        const { stored } = await client.orm.public.StoredFile.where({ organizationId })
          .where((row) => row.status.neq(STORED_FILE_STATUS.REJECTED))
          .aggregate((rows) => ({ stored: rows.sum('size') }));
        if ((stored ?? 0) + added > maxOrganizationBytes) {
          throw organizationStorageFull(maxOrganizationBytes);
        }
        await client.orm.public.StoredFile.createAndCount([...files]);
      },
      { readOnly: false },
    );
  }

  async publishBatch(ids: readonly string[], status: 'READY' | 'VERIFYING'): Promise<void> {
    await this.prisma.runTenantScoped(
      async (client) => {
        const updated = await client.orm.public.StoredFile.where((row) => row.id.in([...ids]))
          .where(this.ofCaller({ status: STORED_FILE_STATUS.FINALIZING, deletedAt: null }))
          .updateAndCount({ status });
        if (updated !== ids.length) {
          throw new Error('Upload batch changed before publication');
        }
      },
      { readOnly: false },
    );
  }

  private async setStatus(
    selector: StoredFileSelector,
    from: StoredFileStatus,
    to: StoredFileStatus,
    fields?: StoredFileTransitionFields,
  ): Promise<boolean> {
    const updated = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.StoredFile.where(this.ofCaller(selector))
          .where({ status: from })
          .with((query) => !matchesSoftDeleted(from, to) && query.where({ deletedAt: null }))
          .updateAndCount({ status: to, ...fields }),
      { readOnly: false },
    );
    return updated > 0;
  }

  transition<From extends StoredFileStatus>(
    id: string,
    from: From,
    to: NextStoredFileStatus<From>,
    fields?: StoredFileTransitionFields,
  ): Promise<boolean> {
    return this.setStatus({ id }, from, to, fields);
  }

  transitionByKey<From extends StoredFileStatus>(
    key: string,
    from: From,
    to: NextStoredFileStatus<From>,
    fields?: StoredFileTransitionFields,
  ): Promise<boolean> {
    return this.setStatus({ key }, from, to, fields);
  }

  async deleteIfStatus(id: string, status: StoredFileStatus): Promise<void> {
    await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.StoredFile.where(this.ofCaller({ id }))
          .where({ status })
          .deleteAndCount(),
      { readOnly: false },
    );
  }

  async softDelete(id: string): Promise<boolean> {
    const deleted = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.StoredFile.where(this.ofCaller({ id }))
          .where({ deletedAt: null })
          .updateAndCount({ deletedAt: new Date() }),
      { readOnly: false },
    );
    return deleted > 0;
  }

  private toDomain(row: StoredFileRow): StoredFile {
    return StoredFile.create({
      ...row,
      status: row.status as StoredFileStatus,
      scanOutcome: (row.scanOutcome as MalwareScanOutcome | null) ?? undefined,
    });
  }
}
