import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  ORGANIZATION_DELETION_REPOSITORY,
  type OrganizationDeletionRepositoryPort,
} from '../../domain/ports/organization-deletion-repository.port';
import {
  ORGANIZATION_REPOSITORY,
  type OrganizationRepositoryPort,
} from '../../domain/ports/organization-repository.port';
import {
  DELETION_TOKEN_VALID_HOURS,
  issueDeletionToken,
} from '../../domain/organization-deletion-token';
import { deletionAlreadyScheduled, organizationNotFound } from '../organization-errors';
import { deletionGraceDays } from '../organization-deletion-grace';
import {
  ORGANIZATION_DELETION_DISPATCHER,
  type OrganizationDeletionDispatcher,
} from '../ports/organization-deletion.dispatcher';

export interface DeletionRequester {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

export class RequestOrganizationDeletionCommand extends Command<void> {
  constructor(
    readonly organizationId: string,
    readonly requester: DeletionRequester,
    readonly locale: string,
  ) {
    super();
  }
}

@CommandHandler(RequestOrganizationDeletionCommand)
export class RequestOrganizationDeletionHandler implements ICommandHandler<
  RequestOrganizationDeletionCommand,
  void
> {
  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: OrganizationRepositoryPort,
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
    @Inject(ORGANIZATION_DELETION_DISPATCHER)
    private readonly mails: OrganizationDeletionDispatcher,
  ) {}

  async execute({
    organizationId,
    requester,
    locale,
  }: RequestOrganizationDeletionCommand): Promise<void> {
    const organization = await this.organizations.findSummary(organizationId);
    if (!organization) throw organizationNotFound();

    const token = issueDeletionToken(new Date());
    const requested = await this.deletions.requestUnlessScheduled({
      organizationId,
      requesterId: requester.userId,
      tokenHash: token.hash,
      tokenExpiresAt: token.expiresAt,
    });
    if (!requested) throw deletionAlreadyScheduled();

    await this.mails.dispatch({
      recipient: { name: requester.name, email: requester.email },
      locale,
      organizationName: organization.name,
      token: token.raw,
      tokenValidHours: DELETION_TOKEN_VALID_HOURS,
      graceDays: deletionGraceDays(),
    });
  }
}
