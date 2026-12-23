import { isOwnerRetainedViolation, type PrismaClient } from '@nestjs-fastify-nx/infra/database';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import type {
  InvitationLock,
  Membership,
  MembershipKey,
  MembershipReference,
  OrganizationPolicyRepositoryPort,
  RoleReference,
} from '../../domain/ports/organization-policy-repository.port';
import { lockAndCountRoles } from './lock-and-count-roles.query';

export class PrismaOrganizationPolicyRepository implements OrganizationPolicyRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async findMemberRole({ organizationId, userId }: MembershipKey): Promise<string | null> {
    const member = await this.prisma.member.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { role: true },
    });
    return member?.role ?? null;
  }

  async findActiveMemberRole({ organizationId, userId }: MembershipKey): Promise<string | null> {
    const member = await this.prisma.member.findFirst({
      where: { organizationId, userId, user: { status: USER_STATUS.ACTIVE } },
      select: { role: true },
    });
    return member?.role ?? null;
  }

  findMembership({
    userId,
    organizationId,
    organizationSlug,
  }: MembershipReference): Promise<Membership | null> {
    return this.prisma.member.findFirst({
      where: {
        userId,
        organization: organizationSlug ? { slug: organizationSlug } : { id: organizationId },
      },
      select: { organizationId: true, role: true },
    });
  }

  async findRolePermissions(organizationId: string, roles: readonly string[]): Promise<string[]> {
    const rows = await this.prisma.organizationRole.findMany({
      where: { organizationId, role: { in: [...roles] } },
      select: { permission: true },
    });
    return rows.map(({ permission }) => permission);
  }

  countRoles(organizationId: string, roles: readonly string[]): Promise<number> {
    return this.prisma.organizationRole.count({
      where: { organizationId, role: { in: [...roles] } },
    });
  }

  async lockInvitation({ organizationId, email, roles }: InvitationLock): Promise<void> {
    const key = `invitation:${organizationId}:${email.toLowerCase()}`;
    await this.prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    await this.prisma.$executeRaw`
      SELECT 1
        FROM "organization_roles"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "role" = ANY (${[...roles]}::text[])
       ORDER BY "id"
         FOR KEY SHARE`;
  }

  async lockRole(organizationId: string, { id, name }: RoleReference): Promise<string | null> {
    const idWithoutName = name === undefined ? id : undefined;
    const [target] = await this.prisma.$queryRaw<{ role: string }[]>`
      SELECT "role"
        FROM "organization_roles"
       WHERE "organizationId" = ${organizationId}::uuid
         AND ("role" = ${name ?? null}::text OR "id" = ${idWithoutName ?? null}::uuid)
         FOR UPDATE`;
    return target?.role ?? null;
  }

  lockAndCountRoles(organizationId: string): Promise<number> {
    return lockAndCountRoles(this.prisma, organizationId);
  }

  async lockMemberRemoval(organizationId: string): Promise<void> {
    const key = `member-removal:${organizationId}`;
    await this.prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  async hasPendingInvitation(organizationId: string, role: string): Promise<boolean> {
    const [pending] = await this.prisma.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
          FROM "invitations"
         WHERE "organizationId" = ${organizationId}::uuid
           AND "status" = 'pending'
           AND "expiresAt" > NOW()
           AND ${role} = ANY (parse_member_roles("role"))
      ) AS found`;
    return pending?.found ?? false;
  }

  async isLastOwnerOfOthers(userId: string): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ stranded: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
          FROM "members" AS owned
         WHERE owned."userId" = ${userId}::uuid
           AND 'owner' = ANY (parse_member_roles(owned."role"))
           AND EXISTS (
             SELECT 1
               FROM "members" AS other
              WHERE other."organizationId" = owned."organizationId"
                AND other."userId" <> owned."userId"
           )
           AND NOT EXISTS (
             SELECT 1
               FROM "members" AS other
              WHERE other."organizationId" = owned."organizationId"
                AND other."userId" <> owned."userId"
                AND 'owner' = ANY (parse_member_roles(other."role"))
           )
      ) AS stranded`;
    return row?.stranded ?? false;
  }

  async deleteMemberships(userId: string): Promise<void> {
    await this.prisma.member.deleteMany({ where: { userId } });
  }

  isOwnerRequiredViolation(error: unknown): boolean {
    return isOwnerRetainedViolation(error);
  }
}
