import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import {
  ORGANIZATION_DELETION_REPOSITORY,
  type OrganizationDeletionRepositoryPort,
} from '../../domain/ports/organization-deletion-repository.port';
import type { OrganizationDeletionDto } from '../dto/organization-deletion-application.dto';

export class GetOrganizationDeletionQuery extends Query<OrganizationDeletionDto> {
  constructor(readonly organizationId: string) {
    super();
  }
}

@QueryHandler(GetOrganizationDeletionQuery)
export class GetOrganizationDeletionHandler implements IQueryHandler<
  GetOrganizationDeletionQuery,
  OrganizationDeletionDto
> {
  constructor(
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
  ) {}

  async execute({
    organizationId,
  }: GetOrganizationDeletionQuery): Promise<OrganizationDeletionDto> {
    return { deleteAfter: await this.deletions.findScheduledTime(organizationId) };
  }
}
