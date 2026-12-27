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
      const client = this.prisma.writeTarget();
      await client.query(
        client.raw.sql`SELECT 1 AS alive`.returnsRow({ alive: 'pg/int4@1' }).build(),
      );
      this.logger.debug('DB heartbeat OK');
    } catch (error) {
      this.logger.error({ err: error }, 'DB heartbeat failed');
    } finally {
      this.running = false;
    }
  }
}
