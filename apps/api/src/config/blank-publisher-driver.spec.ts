import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVENT_PUBLISHER_PORT } from '@nestjs-fastify-nx/core';
import { DatabaseModule, PrismaService } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { ConfigModule } from '@nestjs/config';
import { validateConfig } from './env.validation';

describe('EVENT_PUBLISHER_DRIVER is present but blank', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['', '  '])(
    'publishes through the driver that validation reports for %j',
    async (raw) => {
      vi.stubEnv('EVENT_PUBLISHER_DRIVER', raw);
      let validated: string | undefined;
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            validate: (config) => {
              const env = validateConfig(config);
              validated = env.EVENT_PUBLISHER_DRIVER;
              return env;
            },
          }),
          DatabaseModule,
          MessagingModule,
        ],
      })
        .overrideProvider(PrismaService)
        .useValue({})
        .compile();
      const publisher = moduleRef.get<object>(EVENT_PUBLISHER_PORT, { strict: false });
      console.log(
        'AUDIT OUT-05',
        JSON.stringify({ raw, validated, publisher: publisher.constructor.name }),
      );
      expect({ validated, publisher: publisher.constructor.name }).toEqual({
        validated: 'outbox',
        publisher: 'OutboxPublisher',
      });
    },
  );
});
