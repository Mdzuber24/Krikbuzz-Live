import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  matchService as defaultMatchService,
  type MatchService,
} from '../services/matchService.js';
import { MatchNotFoundError } from '../services/simulator.js';

const matchParamsSchema = z.object({
  id: z.string().trim().min(1),
});

const ballsQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
});

export interface MatchRoutesOptions {
  matchService?: MatchService;
}

export async function matchRoutes(
  app: FastifyInstance,
  options: MatchRoutesOptions = {},
): Promise<void> {
  const service = options.matchService ?? defaultMatchService;

  app.get('/api/matches', async (_request, reply) => {
    const matches = await service.listMatches();
    return reply.code(200).send({ matches });
  });

  app.get('/api/matches/:id', async (request, reply) => {
    const params = matchParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: 'Invalid match id',
        details: params.error.flatten().fieldErrors,
      });
    }

    try {
      const detail = await service.getMatchDetail(params.data.id);
      return reply.code(200).send(detail);
    } catch (err: unknown) {
      if (err instanceof MatchNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/matches/:id/balls', async (request, reply) => {
    const params = matchParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: 'Invalid match id',
        details: params.error.flatten().fieldErrors,
      });
    }

    const query = ballsQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({
        error: 'Invalid query parameters',
        details: query.error.flatten().fieldErrors,
      });
    }

    try {
      const balls = await service.getBallsSince(params.data.id, query.data.since);
      return reply.code(200).send({ balls });
    } catch (err: unknown) {
      if (err instanceof MatchNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post(
    '/api/matches/:id/simulate',
    { preHandler: [requireAuth, requireRole('admin')] },
    async (request, reply) => {
      const params = matchParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: 'Invalid match id',
          details: params.error.flatten().fieldErrors,
        });
      }

      try {
        const ball = await service.simulateBall(params.data.id);
        return reply.code(201).send({ ball });
      } catch (err: unknown) {
        if (err instanceof MatchNotFoundError) {
          return reply.code(404).send({ error: err.message });
        }
        throw err;
      }
    },
  );
}
