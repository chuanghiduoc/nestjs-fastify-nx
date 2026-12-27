import { Injectable } from '@nestjs/common';
import {
  holdTransactionLock,
  PrismaService,
  type TransactionClient,
} from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import type { PersonalOrganizationRepositoryPort } from '../../domain/ports/personal-organization-repository.port';

@Injectable()
export class PrismaPersonalOrganizationRepository implements PersonalOrganizationRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findFirstOrganizationId(userId: string): Promise<string | null> {
    const membership = await this.prisma
      .writeTarget()
      .orm.public.Member.where({ userId })
      .select('organizationId')
      .orderBy((row) => row.createdAt.asc())
      .first();
    return membership?.organizationId ?? null;
  }

  async createIfAbsent(userId: string, name: string, slug: string): Promise<string> {
    const create = async (tx: TransactionClient): Promise<string> => {
      await holdTransactionLock(tx, userId);
      const existing = await this.findFirstOrganizationId(userId);
      if (existing) return existing;

      const organization = await tx.orm.public.Organization.select('id').create({ name, slug });
      await tx.orm.public.Member.select('id').create({
        organizationId: organization.id,
        userId,
        role: SYSTEM_ROLES.OWNER,
      });
      return organization.id;
    };

    const transaction = this.prisma.currentTransaction;
    return transaction ? create(transaction) : this.prisma.transaction(create);
  }
}
