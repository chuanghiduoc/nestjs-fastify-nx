import { Injectable } from '@nestjs/common';
import { PrismaService, isOwnerRetainedViolation } from '@nestjs-fastify-nx/infra/database';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import type {
  InactiveUserDeletion,
  InactiveUserRepositoryPort,
  InactiveUsersQuery,
} from '../../domain/ports/inactive-user-repository.port';

type WriteConflict = { meta?: { driverAdapterError?: { cause?: { kind?: string } } } };

export function isRefusedDeletion(error: unknown): boolean {
  const conflict = error as WriteConflict | null;
  return (
    isOwnerRetainedViolation(error) ||
    conflict?.meta?.driverAdapterError?.cause?.kind === 'TransactionWriteConflict'
  );
}

@Injectable()
export class PrismaInactiveUserRepository implements InactiveUserRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findInactiveIds({ changedBefore, afterId, limit }: InactiveUsersQuery): Promise<string[]> {
    const users = await this.prisma.writeTarget().user.findMany({
      where: {
        status: USER_STATUS.INACTIVE,
        statusChangedAt: { lt: changedBefore },
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: limit,
    });
    return users.map(({ id }) => id);
  }

  async deleteInactive(ids: readonly string[], changedBefore: Date): Promise<InactiveUserDeletion> {
    try {
      const { count } = await this.prisma.writeTarget().user.deleteMany({
        where: {
          id: { in: [...ids] },
          status: USER_STATUS.INACTIVE,
          statusChangedAt: { lt: changedBefore },
        },
      });
      return { outcome: 'deleted', count };
    } catch (error) {
      if (isRefusedDeletion(error)) return { outcome: 'refused' };
      throw error;
    }
  }
}
