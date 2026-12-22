import { parseMemberRoles } from '@nestjs-fastify-nx/shared';
import type { OrganizationPolicy } from './auth-policies';

interface OrganizationRequest {
  readonly path: string;
  readonly body: unknown;
  readonly userId: string;
  readonly activeOrganizationId?: string | null;
}

type Body = Readonly<Record<string, unknown>>;

function asBody(value: unknown): Body {
  return typeof value === 'object' && value !== null ? (value as Body) : {};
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

export async function guardOrganizationRequest(
  policy: OrganizationPolicy,
  request: OrganizationRequest,
): Promise<void> {
  const body = asBody(request.body);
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
    case '/organization/update-member-role':
      await policy.assertCanAssignRoles(actor, roles);
      return;
    case '/organization/leave':
    case '/organization/remove-member':
      await policy.serializeMemberRemoval(actor);
      return;
    case '/organization/create-role':
      await policy.assertCanCreateRole(actor);
      return;
    case '/organization/delete-role':
      await policy.assertCanRetireRole(actor, role);
      return;
    case '/organization/update-role':
      if (asText(asBody(body['data'])['roleName']) === undefined) return;
      await policy.assertCanRetireRole(actor, role);
      return;
  }
}
