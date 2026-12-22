import { Inject, Injectable } from '@nestjs/common';
import {
  AUTHORIZATION_PORT,
  DomainException,
  type AuthorizationPort,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, fieldProblem } from '@nestjs-fastify-nx/contracts';
import {
  ORGANIZATION_MEMBERSHIP_PORT,
  type OrganizationMembershipPort,
} from '@nestjs-fastify-nx/modules/organizations/contract';

function issuerLeftOrganization(): DomainException {
  return new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.FORBIDDEN,
      messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
      path: 'organizationId',
      message: 'The issuer is no longer a member of the organization',
    }),
  );
}

interface Issuer {
  readonly organizationId: string;
  readonly userId: string;
}

@Injectable()
export class ApiKeyIssuerService {
  constructor(
    @Inject(AUTHORIZATION_PORT) private readonly authorization: AuthorizationPort,
    @Inject(ORGANIZATION_MEMBERSHIP_PORT) private readonly memberships: OrganizationMembershipPort,
  ) {}

  permissionsOf({ organizationId, userId }: Issuer) {
    return this.authorization.permissionsFor({ type: 'user', userId, organizationId });
  }

  async holdMembership({ organizationId, userId }: Issuer): Promise<void> {
    const held = await this.memberships.holdMembership(organizationId, userId);
    if (!held) throw issuerLeftOrganization();
  }
}
