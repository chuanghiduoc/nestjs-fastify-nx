import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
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

interface StoredFileRow {
  id: string;
  organizationId: string;
  userId: string;
  sourceKey: string;
  key: string;
  bucket: string;
  contentType: string;
  size: number;
  etag: string;
  status: string;
  scanOutcome: string | null;
}

type StoredFileSelector = { id: string } | { key: string };

const PRISMA_UNIQUE_CONSTRAINT_CODE = 'P2002';

function isUniqueConstraintViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === PRISMA_UNIQUE_CONSTRAINT_CODE;
}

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

  private ownedBy<T extends object>(where: T): T & { organizationId: string | undefined } {
    return { ...where, organizationId: this.prisma.organizationId };
  }

  private async findOne(
    where: { sourceKey: string } | { key: string } | { id: string },
  ): Promise<StoredFile | null> {
    const row = await this.prisma.runTenantScoped(
      (client) =>
        client.storedFile.findFirst({ where: this.ownedBy({ ...where, deletedAt: null }) }),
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
      await this.reserve([props]);
      return 'created';
    } catch (err) {
      if (isUniqueConstraintViolation(err)) return 'duplicate';
      throw err;
    }
  }

  async createBatch(props: readonly StoredFileProps[]): Promise<void> {
    if (props.length === 0) throw new Error('Cannot create an empty upload batch');
    await this.reserve(props);
  }

  private reserve(files: readonly StoredFileProps[]): Promise<void> {
    const insert = () => this.insertWithinLimit(files);
    return this.prisma.currentTransaction ? insert() : this.prisma.transaction(insert);
  }

  private insertWithinLimit(files: readonly StoredFileProps[]): Promise<void> {
    const { maxOrganizationBytes } = this.limits;
    const organizationId = files[0]?.organizationId;
    const lock = `stored-file-creation:${organizationId}`;
    const added = files.reduce((total, { size }) => total + size, 0);
    return this.prisma.runTenantScoped(
      async (client) => {
        await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
        const { _sum } = await client.storedFile.aggregate({
          _sum: { size: true },
          where: { organizationId, status: { not: STORED_FILE_STATUS.REJECTED } },
        });
        if ((_sum.size ?? 0) + added > maxOrganizationBytes) {
          throw organizationStorageFull(maxOrganizationBytes);
        }
        await client.storedFile.createMany({ data: [...files] });
      },
      { readOnly: false },
    );
  }

  async publishBatch(ids: readonly string[], status: 'READY' | 'VERIFYING'): Promise<void> {
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      throw new Error('Upload publication requires a nonempty set of distinct IDs');
    }
    await this.prisma.runTenantScoped(
      async (client) => {
        const updated = await client.storedFile.updateMany({
          where: this.ownedBy({
            id: { in: [...ids] },
            status: STORED_FILE_STATUS.FINALIZING,
            deletedAt: null,
          }),
          data: { status },
        });
        if (updated.count !== ids.length) {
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
    const where = matchesSoftDeleted(from, to)
      ? { ...selector, status: from }
      : { ...selector, status: from, deletedAt: null };
    const result = await this.prisma.runTenantScoped(
      (client) =>
        client.storedFile.updateMany({
          where: this.ownedBy(where),
          data: { status: to, ...fields },
        }),
      { readOnly: false },
    );
    return result.count > 0;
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
      (client) => client.storedFile.deleteMany({ where: this.ownedBy({ id, status }) }),
      { readOnly: false },
    );
  }

  async softDelete(id: string): Promise<boolean> {
    const result = await this.prisma.runTenantScoped(
      (client) =>
        client.storedFile.updateMany({
          where: this.ownedBy({ id, deletedAt: null }),
          data: { deletedAt: new Date() },
        }),
      { readOnly: false },
    );
    return result.count > 0;
  }

  private toDomain(row: StoredFileRow): StoredFile {
    return StoredFile.create({
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      sourceKey: row.sourceKey,
      key: row.key,
      bucket: row.bucket,
      contentType: row.contentType,
      size: row.size,
      etag: row.etag,
      status: row.status as StoredFileStatus,
      scanOutcome: (row.scanOutcome as MalwareScanOutcome | null) ?? undefined,
    });
  }
}
