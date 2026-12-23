import { getQueueToken } from '@nestjs/bullmq';
import { generateId, QUEUE_NAMES, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';

export const ORG = generateId();
export const OTHER_ORG = generateId();
export const OWNER = generateId();

export const WITHOUT_EMAIL_QUEUE = {
  provide: getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION),
  useValue: {},
};

export const ORGANIZATIONS = [
  { id: ORG, name: 'First', slug: 'first' },
  { id: OTHER_ORG, name: 'Second', slug: 'second' },
];

export interface MemberValues {
  readonly userId?: string;
  readonly organizationId?: string;
  readonly email?: string;
  readonly name?: string;
  readonly role?: string;
}

export function memberRow({
  userId = generateId(),
  organizationId = ORG,
  email = `${userId}@test.local`,
  name = 'Member',
  role = SYSTEM_ROLES.MEMBER,
}: MemberValues = {}) {
  return {
    role,
    organization: { connect: { id: organizationId } },
    user: { connectOrCreate: { where: { id: userId }, create: { id: userId, email, name } } },
  };
}

export const OWNER_ROW = memberRow({ userId: OWNER, role: SYSTEM_ROLES.OWNER });
