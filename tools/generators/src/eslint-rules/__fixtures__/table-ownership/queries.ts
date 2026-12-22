import type { UserInclude, UserWhereInput } from './generated/prisma/client';

export const WITH_MEMBERSHIPS = { memberships: true };
export const WITHOUT_MEMBERSHIPS = { memberships: false };
export const SUMMARY = { id: true, email: true } as const;
export const QUERIES = { include: WITH_MEMBERSHIPS };

export function byEmail(email: string): UserWhereInput {
  return { OR: [{ email }, { status: 'ACTIVE' }] };
}

export function byRole(role: string): UserWhereInput {
  return { memberships: { some: { role } } };
}

export declare function savedFilter(): UserWhereInput;
export declare function savedInclude(): Promise<UserInclude>;
