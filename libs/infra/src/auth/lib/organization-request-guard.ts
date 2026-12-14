import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import {
  assertRoleNotInvited,
  assertRolesGrantable,
  assertSingleTeam,
  lockInvitation,
  roleNames,
  rolesOfActor,
} from './organization-role-policy';

interface OrganizationRequest {
  readonly path: string;
  readonly body: unknown;
  readonly userId: string;
  readonly activeOrganizationId?: string | null;
}

type Body = Readonly<Record<string, unknown>>;

const GUARDED_PATHS: ReadonlySet<string> = new Set([
  '/organization/invite-member',
  '/organization/update-member-role',
  '/organization/delete-role',
  '/organization/update-role',
]);

function asBody(value: unknown): Body {
  return typeof value === 'object' && value !== null ? (value as Body) : {};
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export async function guardOrganizationRequest(
  prisma: PrismaClient,
  request: OrganizationRequest,
): Promise<void> {
  if (!GUARDED_PATHS.has(request.path)) return;
  const body = asBody(request.body);
  const organizationId = asText(body['organizationId']) ?? request.activeOrganizationId;
  if (!organizationId) return;
  const actorRoles = await rolesOfActor(prisma, { organizationId, userId: request.userId });
  if (actorRoles.length === 0) return;

  const requestedRoles = roleNames(body['role']);
  const reference = { name: asText(body['roleName']), id: asText(body['roleId']) };
  switch (request.path) {
    case '/organization/invite-member':
      assertSingleTeam(body['teamId']);
      await lockInvitation(prisma, organizationId, asText(body['email']) ?? '', requestedRoles);
      await assertRolesGrantable(prisma, organizationId, actorRoles, requestedRoles);
      return;
    case '/organization/update-member-role':
      await assertRolesGrantable(prisma, organizationId, actorRoles, requestedRoles);
      return;
    case '/organization/delete-role':
      await assertRoleNotInvited(prisma, organizationId, reference);
      return;
    case '/organization/update-role':
      if (asText(asBody(body['data'])['roleName']) === undefined) return;
      await assertRoleNotInvited(prisma, organizationId, reference);
      return;
  }
}
