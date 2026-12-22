import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { OrganizationMembershipPort } from '../../contract';

@Injectable()
export class PrismaOrganizationMembershipRepository implements OrganizationMembershipPort {
  constructor(private readonly prisma: PrismaService) {}

  async holdMembership(organizationId: string, userId: string): Promise<boolean> {
    const transaction = this.prisma.currentTransaction;
    if (!transaction) {
      throw new Error('holdMembership requires an active transaction to keep its row lock');
    }
    const held = await transaction.$queryRaw<{ id: string }[]>`
      SELECT "id"
        FROM "members"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "userId" = ${userId}::uuid
         FOR KEY SHARE`;
    return held.length > 0;
  }
}
