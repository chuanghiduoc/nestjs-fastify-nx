import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Injectable()
export class DatabaseHeartbeatService {
  private readonly logger = new Logger(DatabaseHeartbeatService.name);
  // Skip a tick while a prior ping is still in flight (DB hung) so probes don't pile up.
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  async ping(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.prisma.writeTarget().$queryRaw`SELECT 1`;
      this.logger.debug('DB heartbeat OK');
    } catch (error) {
      this.logger.error({ err: error }, 'DB heartbeat failed');
    } finally {
      this.running = false;
    }
  }
}
