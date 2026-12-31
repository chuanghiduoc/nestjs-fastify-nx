import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { Inject } from '@nestjs/common';
import { AUTHORIZATION_PORT, type AuthorizationPort } from '@nestjs-fastify-nx/core';
import {
  ORGANIZATION_ROLE_REPOSITORY,
  type OrganizationRoleRepositoryPort,
  type RoleUpdateOutcome,
} from '../../domain/ports/organization-role-repository.port';
import { toRoleDto, type OrganizationRoleDto } from '../dto/organization-role-application.dto';
import { MembershipOrganizationPolicy } from '../organization-policy';
import { roleChangedConcurrently, roleNotFound } from '../organization-errors';

export interface UpdateOrganizationRoleInput {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly role: string;
  readonly permissions: readonly string[];
}

export class UpdateOrganizationRoleCommand extends Command<OrganizationRoleDto> {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly role: string;
  readonly permissions: readonly string[];

  constructor(input: UpdateOrganizationRoleInput) {
    super();
    this.organizationId = input.organizationId;
    this.actorUserId = input.actorUserId;
    this.role = input.role;
    this.permissions = input.permissions;
  }
}

function assertRoleUpdated(outcome: RoleUpdateOutcome): void {
  switch (outcome) {
    case 'updated':
      return;
    case 'not_found':
      throw roleNotFound();
    case 'stale':
      throw roleChangedConcurrently();
    default: {
      const unhandled: never = outcome;
      throw new Error(`Unhandled role update outcome: ${String(unhandled)}`);
    }
  }
}

@CommandHandler(UpdateOrganizationRoleCommand)
export class UpdateOrganizationRoleHandler implements ICommandHandler<
  UpdateOrganizationRoleCommand,
  OrganizationRoleDto
> {
  constructor(
    @Inject(ORGANIZATION_ROLE_REPOSITORY) private readonly roles: OrganizationRoleRepositoryPort,
    @Inject(AUTHORIZATION_PORT) private readonly authorization: AuthorizationPort,
    private readonly policy: MembershipOrganizationPolicy,
  ) {}

  async execute(command: UpdateOrganizationRoleCommand): Promise<OrganizationRoleDto> {
    const existing = await this.roles.findByName(command.organizationId, command.role);
    if (!existing) throw roleNotFound();

    await this.policy.assertHoldsRole(
      { organizationId: command.organizationId, userId: command.actorUserId },
      existing.role,
    );

    const grantedToActor = await this.authorization.permissionsFor({
      type: 'user',
      userId: command.actorUserId,
      organizationId: command.organizationId,
    });

    const updated = existing.withPermissions(command.permissions, grantedToActor);

    assertRoleUpdated(await this.roles.update(updated));

    return toRoleDto(updated);
  }
}
