import type { FastifyInstance } from 'fastify';
import { getHealthStatus } from '../services/health.service.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/health', async (_request, reply) => {
    return reply.code(200).send(getHealthStatus());
  });
}
