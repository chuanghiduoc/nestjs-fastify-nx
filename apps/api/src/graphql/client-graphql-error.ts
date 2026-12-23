import { GraphQLError } from 'graphql';
import type { ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';

export class ClientGraphqlError extends GraphQLError {
  constructor(
    message: string,
    { code, errors }: { code: string; errors?: readonly ValidationErrorItemDto[] },
  ) {
    super(message, { extensions: { code, ...(errors && { errors }) } });
  }
}
