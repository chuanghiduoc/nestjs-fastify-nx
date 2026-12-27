import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { EVENT_PUBLISHER_PORT } from '@nestjs-fastify-nx/core';
import { EventBusService } from './event-bus.service';
import { OutboxPublisher } from './outbox-publisher.service';

@Module({
  imports: [
    EventEmitterModule.forRoot({
      wildcard: true,
      delimiter: '.',
      maxListeners: 50, // Default 10 triggers MaxListenersExceededWarning in a modular monolith.
    }),
  ],
  providers: [
    EventBusService,
    OutboxPublisher,
    { provide: EVENT_PUBLISHER_PORT, useExisting: OutboxPublisher },
  ],
  exports: [EventBusService, OutboxPublisher, EVENT_PUBLISHER_PORT],
})
export class MessagingModule {}
