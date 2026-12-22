import type { CursorKeyed, DecodedCursor, UserStatusValue } from '@nestjs-fastify-nx/shared';

export const MEMBER_REPOSITORY = Symbol('MEMBER_REPOSITORY');

export interface MemberRecord {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: string;
  readonly status: UserStatusValue;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly membership: CursorKeyed;
}

export interface FindMembersCursorOptions {
  readonly organizationId: string;
  readonly limit: number;
  readonly startingAfter?: DecodedCursor;
  readonly role?: string;
  readonly status?: UserStatusValue;
  readonly search?: string;
}

export interface FindMembersCursorResult {
  readonly items: MemberRecord[];
  readonly hasMore: boolean;
}

export interface MemberRepositoryPort {
  findAllCursor(options: FindMembersCursorOptions): Promise<FindMembersCursorResult>;
}
