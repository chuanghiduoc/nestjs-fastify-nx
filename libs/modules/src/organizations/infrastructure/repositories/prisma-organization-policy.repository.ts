import {
  holdTransactionLock,
  isOwnerRetainedViolation,
  type DatabaseQueries,
  type PrismaService,
} from '@nestjs-fastify-nx/infra/database';
import { param } from '@prisma/orm-postgres/runtime';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import type {
  InvitationLock,
  LockedMember,
  MemberReference,
  Membership,
  MembershipKey,
  MembershipReference,
  OrganizationPolicyRepositoryPort,
  RoleReference,
} from '../../domain/ports/organization-policy-repository.port';
import { lockAndCountRoles } from './lock-and-count-roles.query';

export class PrismaOrganizationPolicyRepository implements OrganizationPolicyRepositoryPort {
  constructor(private readonly client: DatabaseQueries) {}

  static onPrimary(prisma: PrismaService): PrismaOrganizationPolicyRepository {
    return new PrismaOrganizationPolicyRepository(prisma.writeTarget());
  }

  async findMemberRole({ organizationId, userId }: MembershipKey): Promise<string | null> {
    const member = await this.client.orm.public.Member.where({ organizationId, userId })
      .select('role')
      .first();
    return member?.role ?? null;
  }

  async findActiveMemberRole({ organizationId, userId }: MembershipKey): Promise<string | null> {
    const member = await this.client.orm.public.Member.where({ organizationId, userId })
      .where((row) => row.user.some({ status: USER_STATUS.ACTIVE }))
      .select('role')
      .first();
    return member?.role ?? null;
  }

  findMembership({
    userId,
    organizationId,
    organizationSlug,
  }: MembershipReference): Promise<Membership | null> {
    return this.client.orm.public.Member.where({ userId })
      .with((query) =>
        organizationSlug
          ? query.where((row) => row.organization.some({ slug: organizationSlug }))
          : organizationId && query.where({ organizationId }),
      )
      .select('organizationId', 'role')
      .first();
  }

  async findRolePermissions(organizationId: string, roles: readonly string[]): Promise<string[]> {
    const rows = await this.client.orm.public.OrganizationRole.where({ organizationId })
      .where((row) => row.role.in([...roles]))
      .select('permission')
      .all();
    return rows.map(({ permission }) => permission);
  }

  async countRoles(organizationId: string, roles: readonly string[]): Promise<number> {
    const { matching } = await this.client.orm.public.OrganizationRole.where({ organizationId })
      .where((row) => row.role.in([...roles]))
      .aggregate((rows) => ({ matching: rows.count() }));
    return matching;
  }

  async lockInvitation({ organizationId, email, roles }: InvitationLock): Promise<void> {
    await holdTransactionLock(this.client, `invitation:${organizationId}:${email.toLowerCase()}`);
    await this.client.execute(
      this.client.raw.sql`
      SELECT 1
        FROM "organization_roles"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "role" = ANY (string_to_array(${roles.join(',')}, ','))
       ORDER BY "id"
         FOR KEY SHARE`
        .affectedCount()
        .build(),
    );
  }

  lockMember(organizationId: string, reference: MemberReference): Promise<LockedMember | null> {
    return this.client.orm.public.Member.where({ organizationId })
      .with((query) =>
        'email' in reference
          ? query.where((row) => row.user.some({ email: reference.email }))
          : query.where({ id: reference.id }),
      )
      .select('userId', 'role')
      .forUpdate()
      .first();
  }

  async lockRole(organizationId: string, { id, name }: RoleReference): Promise<string | null> {
    const idWithoutName = name === undefined ? id : undefined;
    const [target] = await this.client.query(
      this.client.raw.sql`
      SELECT "role"
        FROM "organization_roles"
       WHERE "organizationId" = ${organizationId}::uuid
         AND ("role" = ${param(name ?? null, { codecId: 'pg/text@1' })} OR "id" = ${param(idWithoutName ?? null, { codecId: 'pg/uuid@1' })})
         FOR UPDATE`
        .returnsRow({ role: 'pg/text@1' })
        .build(),
    );
    return target?.role ?? null;
  }

  lockAndCountRoles(organizationId: string): Promise<number> {
    return lockAndCountRoles(this.client, organizationId);
  }

  async lockMemberRemoval(organizationId: string): Promise<void> {
    await holdTransactionLock(this.client, `member-removal:${organizationId}`);
  }

  async hasPendingInvitation(organizationId: string, role: string): Promise<boolean> {
    const [pending] = await this.client.query(
      this.client.raw.sql`
      SELECT EXISTS (
        SELECT 1
          FROM "invitations"
         WHERE "organizationId" = ${organizationId}::uuid
           AND "status" = 'pending'
           AND "expiresAt" > NOW()
           AND ${role} = ANY (parse_member_roles("role"))
      ) AS found`
        .returnsRow({ found: 'pg/bool@1' })
        .build(),
    );
    return pending?.found ?? false;
  }

  async isLastOwnerOfOthers(userId: string): Promise<boolean> {
    const [row] = await this.client.query(
      this.client.raw.sql`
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
      ) AS stranded`
        .returnsRow({ stranded: 'pg/bool@1' })
        .build(),
    );
    return row?.stranded ?? false;
  }

  async deleteMemberships(userId: string): Promise<void> {
    await this.client.orm.public.Member.where({ userId }).deleteAndCount();
  }

  isOwnerRequiredViolation(error: unknown): boolean {
    return isOwnerRetainedViolation(error);
  }
}
