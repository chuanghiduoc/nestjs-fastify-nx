import type { UserStatusValue } from '@nestjs-fastify-nx/shared';

export interface MemberListItemDto {
  id: string;
  email: string;
  name: string;
  role: string;
  status: UserStatusValue;
  createdAt: Date;
  updatedAt: Date;
}
