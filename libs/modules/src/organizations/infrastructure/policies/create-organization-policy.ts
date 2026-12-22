import type { OrganizationPolicyFactory } from '@nestjs-fastify-nx/infra/auth';
import { MembershipOrganizationPolicy } from '../../application/organization-policy';
import { PrismaOrganizationPolicyRepository } from '../repositories/prisma-organization-policy.repository';

export const createOrganizationPolicy: OrganizationPolicyFactory = (client) =>
  new MembershipOrganizationPolicy(new PrismaOrganizationPolicyRepository(client));
