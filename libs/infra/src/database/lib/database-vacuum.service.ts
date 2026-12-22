import { Injectable, Logger } from '@nestjs/common';
import { Client as PgClient } from 'pg';
import { injectDatabasePassword } from '@nestjs-fastify-nx/shared';

@Injectable()
export class DatabaseVacuumService {
  private readonly logger = new Logger(DatabaseVacuumService.name);

  // Dedicated connection: the pooled client carries DATABASE_STATEMENT_TIMEOUT_MS (30s) and can't
  // guarantee `SET statement_timeout` + VACUUM land on the same backend (VACUUM also can't run in
  // a transaction, ruling out SET LOCAL). DATABASE_DIRECT_URL bypasses a pgbouncer transaction-mode
  // pooler that would otherwise split the two statements across backends; it falls back to
  // DATABASE_URL when no pooler is deployed.
  async vacuum(): Promise<void> {
    this.logger.log('Running VACUUM ANALYZE');
    const client = new PgClient({
      connectionString: injectDatabasePassword(
        process.env['DATABASE_DIRECT_URL'] || process.env['DATABASE_URL'],
        process.env['DB_PASSWORD_FILE'],
      ),
    });
    client.on('error', (err: unknown) => {
      this.logger.error({ err }, 'VACUUM connection failed');
    });
    try {
      await client.connect();
      await client.query('SET statement_timeout = 0');
      await client.query('VACUUM ANALYZE');
      this.logger.log('VACUUM ANALYZE complete');
    } finally {
      await client.end().catch((err: unknown) => {
        this.logger.error({ err }, 'Failed to close VACUUM connection');
      });
    }
  }
}
