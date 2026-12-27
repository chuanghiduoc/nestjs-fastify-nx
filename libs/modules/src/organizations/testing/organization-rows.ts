import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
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

interface MemberStore {
  readonly owner: { readonly db: Pick<PrismaClient, 'orm'> };
  storeUser(user: { id: string; email: string; name: string }): Promise<void>;
}

export async function storeMember(
  store: MemberStore,
  {
    userId = generateId(),
    organizationId = ORG,
    email = `${userId}@test.local`,
    name = 'Member',
    role = SYSTEM_ROLES.MEMBER,
  }: MemberValues = {},
) {
  await store.storeUser({ id: userId, email, name });
  return store.owner.db.orm.public.Member.create({ organizationId, userId, role });
}

export function storeOwner(store: MemberStore) {
  return storeMember(store, { userId: OWNER, role: SYSTEM_ROLES.OWNER });
}
