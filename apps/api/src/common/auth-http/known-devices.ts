import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import fastifyCookie from '@fastify/cookie';
import type { FastifyRequest } from 'fastify';
import { emailOfPasswordReset, isSessionTokenCookie } from '@nestjs-fastify-nx/infra/auth';

const SIGN_IN_SCOPE = '/api/auth/sign-in';
const LIFETIME_SECONDS = 365 * 24 * 60 * 60;
const DEVICE_ID_BYTES = 16;
const COOKIE_NAME = 'known_device';

export function normalizeEmail(email: unknown): string | undefined {
  return (typeof email === 'string' && email.trim().toLowerCase()) || undefined;
}

async function emailOfNewSession(response: Response): Promise<string | undefined> {
  if (!response.headers.getSetCookie().some(isSessionTokenCookie)) return undefined;
  const body = (await response.clone().json()) as { user?: { email?: unknown } } | null;
  return normalizeEmail(body?.user?.email);
}

export class KnownDevices {
  private readonly cookieName: string;

  constructor(
    private readonly secret: string,
    private readonly secure: boolean,
  ) {
    this.cookieName = secure ? `__Secure-${COOKIE_NAME}` : COOKIE_NAME;
  }

  identify(req: FastifyRequest, email: string): string | undefined {
    const [deviceId, signature] = req.cookies[this.cookieName]?.split('.') ?? [];
    if (!deviceId || !signature) return undefined;
    const actual = Buffer.from(signature, 'base64url');
    const expected = this.sign(deviceId, email);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;
    return deviceId;
  }

  hideFromAuth(req: FastifyRequest): void {
    const { headers } = req.raw;
    if (!headers.cookie?.includes(this.cookieName)) return;
    const others = headers.cookie
      .split(';')
      .map((pair) => pair.trim())
      .filter((pair) => !pair.startsWith(`${this.cookieName}=`));
    if (others.length > 0) headers.cookie = others.join('; ');
    else delete headers.cookie;
  }

  async remember(request: Request, response: Response): Promise<void> {
    if (response.status !== HttpStatus.OK) return;
    const email = emailOfPasswordReset(request) ?? (await emailOfNewSession(response));
    if (email) response.headers.append('set-cookie', this.issue(email));
  }

  private issue(email: string): string {
    const deviceId = randomBytes(DEVICE_ID_BYTES).toString('base64url');
    const signature = this.sign(deviceId, email).toString('base64url');
    return fastifyCookie.serialize(this.cookieName, `${deviceId}.${signature}`, {
      path: SIGN_IN_SCOPE,
      maxAge: LIFETIME_SECONDS,
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
    });
  }

  private sign(deviceId: string, email: string): Buffer {
    return createHmac('sha256', this.secret).update(`${COOKIE_NAME}:${deviceId}:${email}`).digest();
  }
}
