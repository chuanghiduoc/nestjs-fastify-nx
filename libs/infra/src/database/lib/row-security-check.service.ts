import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import type { DatabaseQueries } from './prisma-types';

@Injectable()
export class RowSecurityCheckService implements OnModuleInit {
  private readonly logger = new Logger(RowSecurityCheckService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.assertBound('DATABASE_URL', this.prisma.db);
    if (this.prisma.hasReplica) await this.assertBound('DATABASE_REPLICA_URL', this.prisma.dbRead);
  }

  private async assertBound(variable: string, client: DatabaseQueries): Promise<void> {
    const [connection] = await client.query(
      client.raw.sql`
      SELECT current_user::text AS role,
             bool_and(row_security_active(pg_class.oid)) IS NOT FALSE
             AND NOT EXISTS (
               SELECT FROM pg_roles
                WHERE rolname = 'system_access' AND pg_has_role(oid, 'USAGE')
             ) AS bound
        FROM pg_class
       WHERE relrowsecurity AND relnamespace = 'public'::regnamespace`
        .returnsRow({ role: 'pg/text@1', bound: 'pg/bool@1' })
        .build(),
    );
    if (connection?.bound) return;
    const problem = `${variable} connects as "${connection?.role ?? 'unknown'}", which row-level security does not bind. Use the database role of this app.`;
    if (process.env['NODE_ENV'] === 'production') throw new Error(problem);
    this.logger.warn(problem);
  }
}
