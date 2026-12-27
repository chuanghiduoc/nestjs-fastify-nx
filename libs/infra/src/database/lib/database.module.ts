import { Global, Module } from '@nestjs/common';
import { TRANSACTION_PORT } from '@nestjs-fastify-nx/core';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [PrismaService, { provide: TRANSACTION_PORT, useExisting: PrismaService }],
  exports: [PrismaService, TRANSACTION_PORT],
})
export class DatabaseModule {}
