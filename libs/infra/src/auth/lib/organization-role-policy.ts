import { APIError } from 'better-auth/api';
import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { SYSTEM_ROLES, isSystemRole } from '@nestjs-fastify-nx/shared';
import { organizationRoles, withAuthActions } from './organization-access-control';

type Statements = Readonly<Record<string, readonly string[]>>;

interface RoleActor {
  readonly organizationId: string;
  readonly userId: string;
}

interface RoleReference {
  readonly id?: string;
  readonly name?: string;
}

const ROLE_EXCEEDS_GRANT_MESSAGE = 'The role includes a permission that you do not hold';
const ROLE_IN_USE_MESSAGE = 'A pending invitation still names this role';
const SINGLE_TEAM_MESSAGE = 'An invitation accepts one team';

export function roleNames(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  const names = entries
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap((entry) => entry.split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return [...new Set(names)];
}

function grantsOf(statements: Statements): string[] {
  return Object.entries(statements).flatMap(([resource, actions]) =>
    actions.map((action) => `${resource}:${action}`),
  );
}

async function grantsOfRoles(
  prisma: PrismaClient,
  organizationId: string,
  names: readonly string[],
): Promise<Set<string>> {
  const custom = await prisma.organizationRole.findMany({
    where: { organizationId, role: { in: names.filter((name) => !isSystemRole(name)) } },
    select: { permission: true },
  });
  return new Set([
    ...names.filter(isSystemRole).flatMap((name) => grantsOf(organizationRoles[name].statements)),
    ...custom.flatMap(({ permission }) =>
      grantsOf(withAuthActions(JSON.parse(permission) as Record<string, string[]>)),
    ),
  ]);
}

export async function rolesOfActor(prisma: PrismaClient, actor: RoleActor): Promise<string[]> {
  const member = await prisma.member.findUnique({
    where: { organizationId_userId: actor },
    select: { role: true },
  });
  return roleNames(member?.role);
}

export async function assertRolesGrantable(
  prisma: PrismaClient,
  organizationId: string,
  actorRoles: readonly string[],
  requestedRoles: readonly string[],
): Promise<void> {
  if (actorRoles.includes(SYSTEM_ROLES.OWNER)) return;
  const held = await grantsOfRoles(prisma, organizationId, actorRoles);
  const requested = await grantsOfRoles(prisma, organizationId, requestedRoles);
  if ([...requested].every((grant) => held.has(grant))) return;
  throw new APIError('FORBIDDEN', {
    code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
    message: ROLE_EXCEEDS_GRANT_MESSAGE,
  });
}

export function assertSingleTeam(teamId: unknown): void {
  if (!Array.isArray(teamId) || teamId.length <= 1) return;
  throw new APIError('UNPROCESSABLE_ENTITY', {
    code: ERROR_CODES.INVITATION_SINGLE_TEAM_ONLY,
    message: SINGLE_TEAM_MESSAGE,
  });
}

export async function lockInvitation(
  prisma: PrismaClient,
  organizationId: string,
  email: string,
  roles: readonly string[],
): Promise<void> {
  const key = `invitation:${organizationId}:${email.toLowerCase()}`;
  await prisma.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  await prisma.$executeRaw`
    SELECT 1
      FROM "organization_roles"
     WHERE "organizationId" = ${organizationId}::uuid
       AND "role" = ANY (${[...roles]}::text[])
     ORDER BY "id"
       FOR KEY SHARE`;
}

export async function assertRoleNotInvited(
  prisma: PrismaClient,
  organizationId: string,
  reference: RoleReference,
): Promise<void> {
  const [target] = await prisma.$queryRaw<{ role: string }[]>`
    SELECT "role"
      FROM "organization_roles"
     WHERE "organizationId" = ${organizationId}::uuid
       AND ("role" = ${reference.name ?? null}::text OR "id"::text = ${reference.id ?? null}::text)
       FOR UPDATE`;
  if (!target) return;
  const [pending] = await prisma.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
        FROM "invitations"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "status" = 'pending'
         AND "expiresAt" > NOW()
         AND ${target.role} = ANY (parse_member_roles("role"))
    ) AS found`;
  if (!pending?.found) return;
  throw new APIError('CONFLICT', {
    code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE,
    message: ROLE_IN_USE_MESSAGE,
  });
}
