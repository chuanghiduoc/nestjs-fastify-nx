import { existsSync } from 'node:fs';
import { defineConfig as defineOrmConfig } from '@prisma/orm-postgres/config';
import { definePrismaConfig } from 'prisma/config';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default definePrismaConfig({
  orm: defineOrmConfig({
    contract: 'prisma/contract.prisma',
    output: 'libs/infra/src/database/generated/prisma',
    migrations: { dir: 'prisma/migrations' },
    db: {
      connection: process.env['DATABASE_DIRECT_URL'] || process.env['DATABASE_URL'] || '',
    },
  }),
});
