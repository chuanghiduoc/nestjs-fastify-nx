import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { Prisma, type TransactionClient } from '@nestjs-fastify-nx/infra/database';
import {
  groupPermissionsByResource,
  parsePermissionStatements,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import {
  MAX_ROLES_PER_ORGANIZATION,
  OrganizationRole,
} from '../../domain/entities/organization-role.entity';
import type {
  OrganizationRoleRepositoryPort,
  RoleDeletionOutcome,
  RoleUpdateOutcome,
} from '../../domain/ports/organization-role-repository.port';
import { roleAlreadyExists, roleLimitReached } from '../../application/organization-errors';
import { lockAndCountRoles } from './lock-and-count-roles.query';

type OrganizationRoleRow = {
  id: string;
  organizationId: string;
  role: string;
  permission: string;
  createdAt: Date;
  updatedAt: Date | null;
  version: number;
};

function permissionStatements(permissions: readonly Permission[]): string {
  return JSON.stringify(groupPermissionsByResource(permissions));
}

const RAW_QUERY_FAILED = 'P2010';
const HELD_ROLE_CONSTRAINT = 'organization_roles_unheld';

type DriverAdapterFailure = {
  driverAdapterError?: { cause?: { constraint?: { index?: string } } };
};

type DeleteUnlessHeldRow = {
  found: boolean;
  holders: number;
  deleted: boolean;
};

function toEntity(row: OrganizationRoleRow): OrganizationRole {
  return OrganizationRole.reconstitute({
    id: row.id,
    organizationId: row.organizationId,
    role: row.role,
    permissions: parsePermissionStatements(row.permission).granted,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  });
}

export function toDeletionOutcome(row: DeleteUnlessHeldRow | undefined): RoleDeletionOutcome {
  if (!row || !row.found) return 'not_found';
  if (row.deleted) return 'deleted';
  // Not deleted with no holders means a concurrent request removed the row between the snapshot the
  // count came from and the delete — absent, not in use.
  return row.holders > 0 ? 'in_use' : 'not_found';
}

function isHeldRoleRejection(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === RAW_QUERY_FAILED &&
    (err.meta as DriverAdapterFailure | undefined)?.driverAdapterError?.cause?.constraint?.index ===
      HELD_ROLE_CONSTRAINT
  );
}

@Injectable()
export class PrismaOrganizationRoleRepository implements OrganizationRoleRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(organizationId: string): Promise<OrganizationRole[]> {
    const rows = await this.prisma.readTarget().organizationRole.findMany({
      where: { organizationId },
      orderBy: { role: 'asc' },
    });
    return rows.map(toEntity);
  }

  async findByName(organizationId: string, role: string): Promise<OrganizationRole | null> {
    const row = await this.prisma.writeTarget().organizationRole.findUnique({
      where: { organizationId_role: { organizationId, role } },
    });
    return row ? toEntity(row) : null;
  }

  async create(role: OrganizationRole): Promise<void> {
    try {
      const active = this.prisma.currentTransaction;
      if (active) await this.insertWithinLimit(active, role);
      else await this.prisma.transaction((client) => this.insertWithinLimit(client, role));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw roleAlreadyExists();
      }
      throw err;
    }
  }

  async update(role: OrganizationRole): Promise<RoleUpdateOutcome> {
    const client = this.prisma.writeTarget();
    const { count } = await client.organizationRole.updateMany({
      where: {
        id: role.id,
        organizationId: role.organizationId,
        role: role.role,
        version: role.version,
      },
      data: { permission: permissionStatements(role.permissions) },
    });
    if (count > 0) return 'updated';

    const current = await client.organizationRole.findUnique({
      where: { organizationId_role: { organizationId: role.organizationId, role: role.role } },
      select: { id: true },
    });
    return current ? 'stale' : 'not_found';
  }

  async deleteUnlessHeld(organizationId: string, role: string): Promise<RoleDeletionOutcome> {
    try {
      const active = this.prisma.currentTransaction;
      const row = active
        ? await this.deleteWhenUnheld(active, organizationId, role)
        : await this.prisma.transaction((client) =>
            this.deleteWhenUnheld(client, organizationId, role),
          );
      return toDeletionOutcome(row);
    } catch (err) {
      if (isHeldRoleRejection(err)) return 'in_use';
      throw err;
    }
  }

  private async insertWithinLimit(
    client: TransactionClient,
    role: OrganizationRole,
  ): Promise<void> {
    const defined = await lockAndCountRoles(client, role.organizationId);
    if (defined >= MAX_ROLES_PER_ORGANIZATION) throw roleLimitReached();
    await client.organizationRole.create({
      data: {
        id: role.id,
        organizationId: role.organizationId,
        role: role.role,
        permission: permissionStatements(role.permissions),
        createdAt: role.createdAt,
      },
    });
  }

  private async deleteWhenUnheld(
    client: TransactionClient,
    organizationId: string,
    role: string,
  ): Promise<DeleteUnlessHeldRow | undefined> {
    await client.$executeRaw`
      SELECT 1
        FROM "organization_roles"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "role" = ${role}
         FOR UPDATE`;
    const rows = await client.$queryRaw<DeleteUnlessHeldRow[]>`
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
    `;
    return rows[0];
  }
}
