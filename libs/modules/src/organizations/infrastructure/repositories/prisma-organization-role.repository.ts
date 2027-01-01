import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  isConstraintViolation,
  isUniqueViolation,
  type TransactionClient,
} from '@nestjs-fastify-nx/infra/database';
import {
  groupPermissionsByResource,
  parsePermissionStatements,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import {
  MAX_ROLES_PER_ORGANIZATION,
  OrganizationRole,
  type OrganizationRoleProps,
} from '../../domain/entities/organization-role.entity';
import type {
  OrganizationRoleRepositoryPort,
  RoleDeletionOutcome,
  RoleUpdateOutcome,
} from '../../domain/ports/organization-role-repository.port';
import { roleAlreadyExists, roleLimitReached } from '../../application/organization-errors';
import { lockAndCountRoles } from './lock-and-count-roles.query';

type OrganizationRoleRow = Omit<OrganizationRoleProps, 'permissions'> & { permission: string };

function permissionStatements(permissions: readonly Permission[]): string {
  return JSON.stringify(groupPermissionsByResource(permissions));
}

const HELD_ROLE_CONSTRAINT = 'organization_roles_unheld';

type DeleteUnlessHeldRow = {
  found: boolean;
  holders: number;
  deleted: boolean;
};

function toEntity({ permission, ...row }: OrganizationRoleRow): OrganizationRole {
  return OrganizationRole.reconstitute({
    ...row,
    permissions: parsePermissionStatements(permission).granted,
  });
}

export function toDeletionOutcome(row: DeleteUnlessHeldRow | undefined): RoleDeletionOutcome {
  if (!row || !row.found) return 'not_found';
  if (row.deleted) return 'deleted';
  // Not deleted with no holders means a concurrent request removed the row between the snapshot the
  // count came from and the delete — absent, not in use.
  return row.holders > 0 ? 'in_use' : 'not_found';
}

@Injectable()
export class PrismaOrganizationRoleRepository implements OrganizationRoleRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(organizationId: string): Promise<OrganizationRole[]> {
    const rows = await this.prisma
      .readTarget()
      .orm.public.OrganizationRole.where({ organizationId })
      .orderBy((row) => row.role.asc())
      .all();
    return rows.map(toEntity);
  }

  async findByName(organizationId: string, role: string): Promise<OrganizationRole | null> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.OrganizationRole.where({ organizationId, role })
      .first();
    return row ? toEntity(row) : null;
  }

  async create(role: OrganizationRole): Promise<void> {
    try {
      await this.prisma.transaction((client) => this.insertWithinLimit(client, role));
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw roleAlreadyExists();
      }
      throw err;
    }
  }

  async update(role: OrganizationRole): Promise<RoleUpdateOutcome> {
    return this.prisma.transaction((client) => this.updateVersion(client, role));
  }

  async deleteUnlessHeld(role: OrganizationRole): Promise<RoleDeletionOutcome> {
    try {
      return await this.prisma.transaction((client) => this.deleteWhenUnheld(client, role));
    } catch (err) {
      if (isConstraintViolation(err, HELD_ROLE_CONSTRAINT)) return 'in_use';
      throw err;
    }
  }

  private async updateVersion(
    client: TransactionClient,
    role: OrganizationRole,
  ): Promise<RoleUpdateOutcome> {
    const count = await client.orm.public.OrganizationRole.where({
      id: role.id,
      organizationId: role.organizationId,
      role: role.role,
      version: role.version,
    }).updateAndCount({ permission: permissionStatements(role.permissions) });
    if (count > 0) return 'updated';

    const current = await client.orm.public.OrganizationRole.where({
      organizationId: role.organizationId,
      role: role.role,
    })
      .select('id')
      .first();
    return current ? 'stale' : 'not_found';
  }

  private async insertWithinLimit(
    client: TransactionClient,
    role: OrganizationRole,
  ): Promise<void> {
    const defined = await lockAndCountRoles(client, role.organizationId);
    if (defined >= MAX_ROLES_PER_ORGANIZATION) throw roleLimitReached();
    await client.orm.public.OrganizationRole.create({
      id: role.id,
      organizationId: role.organizationId,
      role: role.role,
      permission: permissionStatements(role.permissions),
      createdAt: role.createdAt,
    });
  }

  private async deleteWhenUnheld(
    client: TransactionClient,
    { id, organizationId, role, version }: OrganizationRole,
  ): Promise<RoleDeletionOutcome> {
    const locked = await client.orm.public.OrganizationRole.where({ organizationId, role })
      .select('id', 'version')
      .forUpdate()
      .first();
    if (!locked) return 'not_found';
    if (locked.id !== id || locked.version !== version) return 'stale';
    const [outcome] = await client.query(
      client.raw.sql`
      WITH target AS (
        SELECT "id"
          FROM "organization_roles"
         WHERE "organizationId" = ${organizationId}::uuid
           AND "role" = ${role}
      ),
      holders AS (
        SELECT (
          SELECT COUNT(*)
            FROM "members"
           WHERE "organizationId" = ${organizationId}::uuid
             AND ${role} = ANY(parse_member_roles("role"))
        )::int + (
          SELECT COUNT(*)
            FROM "invitations"
           WHERE "organizationId" = ${organizationId}::uuid
             AND "status" = 'pending'
             AND "expiresAt" > NOW()
             AND ${role} = ANY(parse_member_roles("role"))
        )::int AS "count"
      ),
      deleted AS (
        DELETE FROM "organization_roles"
         WHERE "id" IN (SELECT "id" FROM target)
           AND (SELECT "count" FROM holders) = 0
        RETURNING "id"
      )
      SELECT EXISTS (SELECT 1 FROM target) AS "found",
             (SELECT "count" FROM holders) AS "holders",
             EXISTS (SELECT 1 FROM deleted) AS "deleted"
    `
        .returnsRow({ found: 'pg/bool@1', holders: 'pg/int4@1', deleted: 'pg/bool@1' })
        .build(),
    );
    return toDeletionOutcome(outcome);
  }
}
