import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  isOwnerRetainedViolation,
  isWriteConflict,
} from '@nestjs-fastify-nx/infra/database';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import type {
  InactiveUserDeletion,
  InactiveUserRepositoryPort,
  InactiveUsersQuery,
} from '../../domain/ports/inactive-user-repository.port';

@Injectable()
export class PrismaInactiveUserRepository implements InactiveUserRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findInactiveIds({ changedBefore, afterId, limit }: InactiveUsersQuery): Promise<string[]> {
    const users = await this.prisma
      .writeTarget()
      .orm.public.User.where({ status: USER_STATUS.INACTIVE })
      .where((row) => row.statusChangedAt.lt(changedBefore))
      .with((query) => afterId && query.where((row) => row.id.gt(afterId)))
      .select('id')
      .orderBy((row) => row.id.asc())
      .limit(limit)
      .all();
    return users.map(({ id }) => id);
  }

  async deleteInactive(ids: readonly string[], changedBefore: Date): Promise<InactiveUserDeletion> {
    try {
      const count = await this.prisma
        .writeTarget()
        .orm.public.User.where({ status: USER_STATUS.INACTIVE })
        .where((row) => row.id.in([...ids]))
        .where((row) => row.statusChangedAt.lt(changedBefore))
        .deleteAndCount();
      return { outcome: 'deleted', count };
    } catch (error) {
      if (isOwnerRetainedViolation(error) || isWriteConflict(error)) return { outcome: 'refused' };
      throw error;
    }
  }
}
