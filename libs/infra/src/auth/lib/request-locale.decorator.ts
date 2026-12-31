import type { ExecutionContext } from '@nestjs/common';
import { createParamDecorator } from '@nestjs/common';
import { resolveRequestLocale } from '@nestjs-fastify-nx/infra/i18n';
import { requestOf } from './request-context';

export const RequestLocale = createParamDecorator((_data: unknown, ctx: ExecutionContext): string =>
  resolveRequestLocale(requestOf(ctx)),
);
