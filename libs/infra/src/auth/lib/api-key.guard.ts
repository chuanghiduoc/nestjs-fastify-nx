import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { ClsService } from 'nestjs-cls';
import { REQUEST_CONTEXT_KEYS, type RequestContextStore } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { looksLikeApiKey } from '@nestjs-fastify-nx/shared';
import { ALLOW_API_KEY_KEY } from './allow-api-key.decorator';
import { isPublic, requestOf } from './request-context';
import type { AuthenticatedApiKey } from './api-key.types';
import { AUTH_POLICIES, type AuthPolicies } from './auth-policies';

type RequestWithApiKey = FastifyRequest & { apiKey?: AuthenticatedApiKey };

const BEARER_PREFIX = 'Bearer ';

// 401 rather than a DomainException: this runs in the transport layer alongside BetterAuthGuard,
// where the status is known and no domain rule was violated.
function invalidCredential(): UnauthorizedException {
  return new UnauthorizedException({
    code: ERROR_CODES.API_KEY_INVALID_CREDENTIAL,
    messageKey: I18N_KEYS.errors.api_keys.invalid_credential,
    message: 'API key is missing, revoked, or expired',
  });
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_POLICIES) private readonly policies: AuthPolicies,
    private readonly cls: ClsService<RequestContextStore>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() === 'ws') return true;

    if (isPublic(this.reflector, context)) return true;

    const request = requestOf<RequestWithApiKey>(context);
    const presented = this.extractKey(request);
    if (!presented) return true;

    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_API_KEY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // Refusing before the lookup keeps a key presented to a session-only route from being
    // confirmed or denied by timing, and stops it reaching a handler that expects a user.
    if (!allowed) throw invalidCredential();

    const apiKey = await this.policies.apiKeys.authenticate(presented);
    if (!apiKey) throw invalidCredential();

    request.apiKey = apiKey;
    if (this.cls.isActive()) {
      this.cls.set(REQUEST_CONTEXT_KEYS.organizationId, apiKey.organizationId);
    }
    return true;
  }

  private extractKey(request: FastifyRequest): string | null {
    const header = request.headers['x-api-key'];
    const fromHeader = Array.isArray(header) ? header[0] : header;
    if (fromHeader && looksLikeApiKey(fromHeader)) return fromHeader;

    const authorization = request.headers.authorization;
    if (!authorization?.startsWith(BEARER_PREFIX)) return null;

    const candidate = authorization.slice(BEARER_PREFIX.length).trim();
    return looksLikeApiKey(candidate) ? candidate : null;
  }
}
