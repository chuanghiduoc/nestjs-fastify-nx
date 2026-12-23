import fastifyUnderPressure from '@fastify/under-pressure';
import { HttpStatus } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import { sendProblem } from '../filters/problem-details.helper';

const RETRY_AFTER_OVERLOAD_SECONDS = 10;

export async function registerLoadShedding(
  fastify: FastifyInstance,
  maxEventLoopDelay: number,
): Promise<void> {
  await fastify.register(fastifyUnderPressure, {
    maxEventLoopDelay,
    pressureHandler: async (req, reply) => {
      await sendProblem(req, reply, {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        detail: 'Server is under heavy load; please retry shortly.',
        headers: { 'retry-after': String(RETRY_AFTER_OVERLOAD_SECONDS) },
      });
    },
  });
}
