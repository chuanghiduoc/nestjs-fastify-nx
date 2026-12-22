import { Field, ID, ObjectType } from '@nestjs/graphql';
import type { UserStatusValue } from '@nestjs-fastify-nx/shared';
import { UserStatus } from './user-enums';

@ObjectType({ isAbstract: true })
export abstract class MemberIdentityFields {
  @Field(() => ID)
  id!: string;

  @Field()
  email!: string;

  @Field()
  name!: string;

  @Field(() => UserStatus)
  status!: UserStatusValue;

  @Field()
  createdAt!: Date;

  @Field()
  updatedAt!: Date;
}
