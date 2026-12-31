import { Command } from '@nestjs/cqrs';

export interface DeleteOrganizationRoleInput {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly role: string;
}

export class DeleteOrganizationRoleCommand extends Command<void> {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly role: string;

  constructor(input: DeleteOrganizationRoleInput) {
    super();
    this.organizationId = input.organizationId;
    this.actorUserId = input.actorUserId;
    this.role = input.role;
  }
}
import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { ORGANIZATION_ROLE_REPOSITORY } from '../../domain/ports/organization-role-repository.port';
import type { OrganizationRoleRepositoryPort } from '../../domain/ports/organization-role-repository.port';
import { MembershipOrganizationPolicy } from '../organization-policy';
import { roleChangedConcurrently, roleInUse, roleNotFound } from '../organization-errors';

@CommandHandler(DeleteOrganizationRoleCommand)
export class DeleteOrganizationRoleHandler implements ICommandHandler<
  DeleteOrganizationRoleCommand,
  void
> {
  constructor(
    @Inject(ORGANIZATION_ROLE_REPOSITORY) private readonly roles: OrganizationRoleRepositoryPort,
    private readonly policy: MembershipOrganizationPolicy,
  ) {}

  async execute(command: DeleteOrganizationRoleCommand): Promise<void> {
    const existing = await this.roles.findByName(command.organizationId, command.role);
    if (!existing) throw roleNotFound();

    await this.policy.assertHoldsRole(
      { organizationId: command.organizationId, userId: command.actorUserId },
      existing.role,
    );

    const outcome = await this.roles.deleteUnlessHeld(existing);

    switch (outcome) {
      case 'deleted':
        return;
      case 'in_use':
        throw roleInUse();
      case 'not_found':
        throw roleNotFound();
      case 'stale':
        throw roleChangedConcurrently();
      default: {
        const unhandled: never = outcome;
        throw new Error(`Unhandled role deletion outcome: ${String(unhandled)}`);
      }
    }
  }
}
