import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { parseCommaSeparatedList } from '../http/comma-separated-list';
import type { EnvConfig } from '../../config/env.validation';

const CIDR_BY_FAMILY = { ipv4: z.cidrv4(), ipv6: z.cidrv6() };

// Fails closed on empty/invalid METRICS_ALLOW_CIDRS. Loopback is always allowed.
@Injectable()
export class MetricsIpAllowGuard implements CanActivate {
  private readonly allowlist = new BlockList();

  constructor(config: ConfigService<EnvConfig, true>) {
    const rules = parseCommaSeparatedList(config.get('METRICS_ALLOW_CIDRS', { infer: true }));
    for (const rule of rules) this.addRule(rule);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const ip = request.socket?.remoteAddress ?? '';

    if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
      return true;
    }

    const family = isIP(ip);
    return family !== 0 && this.allowlist.check(ip, family === 6 ? 'ipv6' : 'ipv4');
  }

  private addRule(rule: string): void {
    const separator = rule.lastIndexOf('/');
    const address = separator === -1 ? rule : rule.slice(0, separator);
    const family = isIP(address);
    if (family === 0) return;
    const type = family === 6 ? 'ipv6' : 'ipv4';

    try {
      if (separator === -1) {
        this.allowlist.addAddress(address, type);
      } else if (CIDR_BY_FAMILY[type].safeParse(rule).success) {
        this.allowlist.addSubnet(address, Number(rule.slice(separator + 1)), type);
      }
    } catch {
      return;
    }
  }
}
