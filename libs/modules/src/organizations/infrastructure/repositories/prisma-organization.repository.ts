import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type {
  OrganizationRepositoryPort,
  OrganizationSummary,
} from '../../domain/ports/organization-repository.port';
import { pendingInvitation } from './pending-invitation.where';

@Injectable()
export class PrismaOrganizationRepository implements OrganizationRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findSummary(organizationId: string): Promise<OrganizationSummary | null> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.Organization.whereUnique({ id: organizationId })
      .select('id', 'name', 'slug', 'logo', 'createdAt')
      .include('members', (members) => members.count())
      .include('teams', (teams) => teams.count())
      .include('invitations', (invitations) =>
        invitations.where(pendingInvitation(new Date())).count(),
      )
      .first();
    if (!row) return null;

    const { members, teams, invitations, ...organization } = row;
    return {
      ...organization,
      memberCount: members,
      teamCount: teams,
      pendingInvitationCount: invitations,
    };
  }

  async deleteMemberless(minAgeDays: number, limit: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { affectedRows } = await client.execute(
      client.raw.sql`
        DELETE FROM "organizations"
         WHERE id IN (
           SELECT o.id FROM "organizations" o
            WHERE o."createdAt" < NOW() - make_interval(days => ${minAgeDays})
              AND NOT EXISTS (SELECT 1 FROM "members" m WHERE m."organizationId" = o.id)
            LIMIT ${limit}
         )`
        .affectedCount()
        .build(),
    );
    return affectedRows;
  }
}
