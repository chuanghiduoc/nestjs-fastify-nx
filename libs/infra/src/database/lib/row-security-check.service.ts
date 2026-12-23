import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService, type TransactionClient } from './prisma.service';

@Injectable()
export class RowSecurityCheckService implements OnModuleInit {
  private readonly logger = new Logger(RowSecurityCheckService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.assertBound('DATABASE_URL', this.prisma.db);
    if (this.prisma.hasReplica) await this.assertBound('DATABASE_REPLICA_URL', this.prisma.dbRead);
  }

  private async assertBound(variable: string, client: TransactionClient): Promise<void> {
    const [{ role, bound }] = await client.$queryRaw<{ role: string; bound: boolean }[]>`
      SELECT current_user::text AS role,
             bool_and(row_security_active(pg_class.oid)) IS NOT FALSE
             AND NOT EXISTS (
               SELECT FROM pg_policies
                WHERE schemaname = 'public' AND current_user = ANY (roles)
             ) AS bound
        FROM pg_class
       WHERE relrowsecurity AND relnamespace = 'public'::regnamespace`;
    if (bound) return;
    const problem = `${variable} connects as "${role}", which row-level security does not bind. Use the database role of this app.`;
    if (process.env['NODE_ENV'] === 'production') throw new Error(problem);
    this.logger.warn(problem);
  }
}
