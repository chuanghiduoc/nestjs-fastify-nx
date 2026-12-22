import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { TERM_REPOSITORY } from './term-repository.port';
import { PrismaTermRepository } from './prisma-term.repository';
import { ListPublishedTermsHandler } from './list-published-terms';
import { ListDraftTermsHandler } from './list-draft-terms';
import { GetLatestTermHandler } from './get-latest-term';
import { ListMyTermAcceptancesHandler } from './list-my-term-acceptances';
import { CreateTermHandler } from './create-term';
import { PublishTermHandler } from './publish-term';
import { AcceptTermHandler } from './accept-term';
import { TermsController } from './terms.controller';

@Module({
  imports: [DatabaseModule, MessagingModule],
  controllers: [TermsController],
  providers: [
    { provide: TERM_REPOSITORY, useClass: PrismaTermRepository },
    ListPublishedTermsHandler,
    ListDraftTermsHandler,
    GetLatestTermHandler,
    ListMyTermAcceptancesHandler,
    CreateTermHandler,
    PublishTermHandler,
    AcceptTermHandler,
  ],
})
export class TermsModule {}
