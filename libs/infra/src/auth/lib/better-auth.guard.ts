import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyRequest } from 'fastify';
import * as Sentry from '@sentry/nestjs';
import { ClsService } from 'nestjs-cls';
import { I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { REQUEST_CONTEXT_KEYS, type RequestContextStore } from '@nestjs-fastify-nx/core';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { BETTER_AUTH_INSTANCE } from './better-auth-instance.token';
import type { BetterAuthInstance } from './better-auth.config';
import type { AuthenticatedSession } from './better-auth.types';
import { isPublic, replyOf, requestOf } from './request-context';
import { isSessionTokenCookie } from './session-cookie';

@Injectable()
export class BetterAuthGuard implements CanActivate {
  constructor(
    @Inject(BETTER_AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
    private readonly reflector: Reflector,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // WebSocket connections are authenticated by the socket.io middleware (createWsAuthMiddleware),
    // periodically revalidated, and rate-limited per frame by applyWsMessageRateLimit; this
    // HTTP/GraphQL guard would misread the socket as a request. As a global APP_GUARD it also fires
    // on @SubscribeMessage handlers, so skip the ws context here.
    if (context.getType() === 'ws') return true;

    if (isPublic(this.reflector, context)) return true;

    const request = requestOf<FastifyRequest>(context);

    // ApiKeyGuard runs first and only stamps this after verifying the key against a route that
    // opted into machine access, so there is no session to resolve and nothing to revalidate.
    if ((request as FastifyRequest & { apiKey?: unknown }).apiKey) return true;

    const { response: session, headers: sessionHeaders } = await this.auth.api.getSession({
      returnHeaders: true,
      // role/status are authorization inputs. Cookie-cache values may remain valid after an
      // admin deactivates or demotes a user, so always revalidate them here.
      query: { disableCookieCache: true },
      headers: fromNodeHeaders(request.headers as Record<string, string | string[]>),
    });

    if (!session || !session.user || !session.session) {
      throw new UnauthorizedException({
        messageKey: I18N_KEYS.errors.auth.session_missing,
        message: 'Session not found or expired',
      });
    }

    // Explicit expiry check closes the cache-hit race window where getSession() serves stale data
    // for a few ms after the session row was revoked — cheap because the value is already in memory.
    const expiresAt = session.session.expiresAt;
    if (expiresAt && new Date(expiresAt).getTime() < Date.now()) {
      throw new UnauthorizedException({
        messageKey: I18N_KEYS.errors.auth.session_expired,
        message: 'Session expired',
      });
    }

    const user = session.user as unknown as {
      id: string;
      email: string;
      name: string;
      role: string;
      status: string;
    };

    // 403, not 401: the session is valid, so re-authenticating cannot help. Raw Better Auth routes
    // enforce status in their hooks; internal session reads leave this transport's denial to us.
    if (user.status !== USER_STATUS.ACTIVE) {
      throw new ForbiddenException({
        messageKey: I18N_KEYS.errors.auth.account_inactive,
        message: 'Account is not active',
      });
    }

    const activeScope = session.session as unknown as {
      activeOrganizationId?: string | null;
      activeTeamId?: string | null;
    };

    const { organizationId, teamId, memberRole } = await this.resolveActiveScope(
      activeScope,
      user.id,
    );

    const authenticatedSession: AuthenticatedSession = {
      userId: user.id,
      email: user.email,
      name: user.name ?? '',
      role: user.role,
      status: user.status,
      sessionId: session.session.id,
      ...(organizationId ? { organizationId } : {}),
      ...(teamId ? { teamId } : {}),
    };

    (request as FastifyRequest & { user: AuthenticatedSession }).user = authenticatedSession;

    // userId isn't known until the session resolves here, so it's seeded into CLS (and
    // Sentry's scope) from the guard rather than the request-start middleware — both then
    // read back the same value for the rest of the request (logs, error tags).
    if (this.cls.isActive()) {
      this.cls.set(REQUEST_CONTEXT_KEYS.userId, user.id);
      if (authenticatedSession.organizationId) {
        this.cls.set(REQUEST_CONTEXT_KEYS.organizationId, authenticatedSession.organizationId);
        this.cls.set(REQUEST_CONTEXT_KEYS.memberRole, memberRole);
      }
    }
    Sentry.setUser({ id: user.id });
    this.forwardRenewedCookies(context, request, sessionHeaders);

    return true;
  }

  private forwardRenewedCookies(
    context: ExecutionContext,
    request: FastifyRequest,
    sessionHeaders: Headers,
  ): void {
    if (request.headers.authorization) return;
    const cookies = sessionHeaders.getSetCookie();
    if (!cookies.some(isSessionTokenCookie)) return;
    replyOf(context).header('set-cookie', cookies);
  }

  private async resolveActiveScope(
    activeScope: { activeOrganizationId?: string | null; activeTeamId?: string | null },
    userId: string,
  ): Promise<{ organizationId?: string; teamId?: string; memberRole?: string }> {
    if (!activeScope.activeOrganizationId) return {};

    const membership = await this.prisma.db.member.findUnique({
      where: {
        organizationId_userId: {
          organizationId: activeScope.activeOrganizationId,
          userId,
        },
      },
      select: { organizationId: true, role: true },
    });
    if (!membership) return {};

    const { organizationId, role: memberRole } = membership;
    if (!activeScope.activeTeamId) return { organizationId, memberRole };

    const teamMembership = await this.prisma.db.teamMember.findFirst({
      where: {
        teamId: activeScope.activeTeamId,
        userId,
        team: { organizationId },
      },
      select: { teamId: true },
    });
    if (!teamMembership) return { organizationId, memberRole };

    return { organizationId, teamId: teamMembership.teamId, memberRole };
  }
}
