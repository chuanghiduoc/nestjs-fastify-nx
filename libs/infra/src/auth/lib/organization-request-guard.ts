import { PERMISSIONS, parseMemberRoles, type Permission } from '@nestjs-fastify-nx/shared';
import type {
  OrganizationMemberReference,
  OrganizationPolicy,
  OrganizationReader,
} from './auth-policies';

interface OrganizationRequest {
  readonly path: string;
  readonly body: unknown;
  readonly query: unknown;
  readonly userId: string;
  readonly activeOrganizationId?: string | null;
}

type Fields = Readonly<Record<string, unknown>>;

interface ReadRule {
  readonly permissions: readonly Permission[];
  readonly acceptsSlug: boolean;
}

function asFields(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? (value as Fields) : {};
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function asId(value: unknown): string | undefined {
  return asText(value)?.toLowerCase();
}

function asList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [value];
}

function requestedRoles(value: unknown): string[] {
  const names = asList(value)
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap(parseMemberRoles);
  return [...new Set(names)];
}

function removedMember(memberIdOrEmail: string): OrganizationMemberReference {
  return memberIdOrEmail.includes('@')
    ? { email: memberIdOrEmail.toLowerCase() }
    : { id: memberIdOrEmail };
}

const ACTIVE_MEMBER_ROLE_PATH = '/organization/get-active-member-role';

export const ORGANIZATION_READS: Readonly<Record<string, ReadRule>> = {
  '/organization/get-organization': {
    permissions: [PERMISSIONS.ORGANIZATION_READ],
    acceptsSlug: true,
  },
  '/organization/get-full-organization': {
    permissions: [PERMISSIONS.ORGANIZATION_READ, PERMISSIONS.MEMBER_READ, PERMISSIONS.TEAM_READ],
    acceptsSlug: true,
  },
  '/organization/list-members': { permissions: [PERMISSIONS.MEMBER_READ], acceptsSlug: true },
  '/organization/list-teams': { permissions: [PERMISSIONS.TEAM_READ], acceptsSlug: false },
  [ACTIVE_MEMBER_ROLE_PATH]: { permissions: [PERMISSIONS.MEMBER_READ], acceptsSlug: true },
};

function readsOwnRole(path: string, query: Fields): boolean {
  return path === ACTIVE_MEMBER_ROLE_PATH && query['userId'] === undefined;
}

function readerOf(request: OrganizationRequest, query: Fields, rule: ReadRule): OrganizationReader {
  const { userId, activeOrganizationId } = request;
  const organizationSlug = rule.acceptsSlug ? asText(query['organizationSlug']) : undefined;
  if (organizationSlug) return { userId, organizationSlug };
  return {
    userId,
    organizationId: asId(query['organizationId']) ?? activeOrganizationId ?? undefined,
  };
}

async function guardOrganizationRead(
  policy: OrganizationPolicy,
  request: OrganizationRequest,
  rule: ReadRule,
): Promise<void> {
  const query = asFields(request.query);
  if (readsOwnRole(request.path, query)) return;
  await policy.assertCanRead(readerOf(request, query, rule), rule.permissions);
}

export async function guardOrganizationRequest(
  policy: OrganizationPolicy,
  request: OrganizationRequest,
): Promise<void> {
  const readRule = ORGANIZATION_READS[request.path];
  if (readRule) return guardOrganizationRead(policy, request, readRule);

  const body = asFields(request.body);
  const organizationId = asId(body['organizationId']) ?? request.activeOrganizationId;
  if (!organizationId) return;

  const actor = { organizationId, userId: request.userId };
  const roles = requestedRoles(body['role']);
  const role = { name: asText(body['roleName']), id: asId(body['roleId']) };
  switch (request.path) {
    case '/organization/invite-member':
      await policy.assertCanInvite(actor, {
        email: asText(body['email']) ?? '',
        roles,
        teamIds: asList(body['teamId']),
      });
      return;
    case '/organization/update-member-role': {
      const memberId = asText(body['memberId']);
      if (memberId === undefined) return;
      await policy.assertCanChangeMemberRole(actor, { member: { id: memberId }, roles });
      return;
    }
    case '/organization/leave':
      await policy.serializeMemberRemoval(actor);
      return;
    case '/organization/remove-member': {
      const memberIdOrEmail = asText(body['memberIdOrEmail']);
      if (memberIdOrEmail === undefined) return;
      await policy.assertCanRemoveMember(actor, removedMember(memberIdOrEmail));
      return;
    }
    case '/organization/create-role':
      await policy.assertCanCreateRole(actor);
      return;
    case '/organization/delete-role':
      await policy.assertCanRetireRole(actor, role);
      return;
    case '/organization/update-role':
      if (asText(asFields(body['data'])['roleName']) === undefined) {
        await policy.assertCanUpdateRole(actor, role);
        return;
      }
      await policy.assertCanRetireRole(actor, role);
      return;
  }
}
