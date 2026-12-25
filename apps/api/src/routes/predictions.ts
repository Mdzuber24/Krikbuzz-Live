import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  PredictionError,
  predictionBodySchema,
  predictionService as defaultPredictionService,
  type PredictionService,
} from '../services/predictionService.js';

const matchParamsSchema = z.object({
  id: z.string().trim().min(1),
});

export interface PredictionRoutesOptions {
  predictionService?: PredictionService;
}

export async function predictionRoutes(
  app: FastifyInstance,
  options: PredictionRoutesOptions = {},
): Promise<void> {
  const service = options.predictionService ?? defaultPredictionService;

  app.post(
    '/api/matches/:id/predictions',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.code(401).send({ error: 'Unauthorized' });
      }

      const params = matchParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: 'Invalid match id',
          details: params.error.flatten().fieldErrors,
        });
      }

      const body = predictionBodySchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'Invalid request body',
          details: body.error.flatten().fieldErrors,
        });
      }

      try {
        const prediction = await service.submitPrediction({
          matchId: params.data.id,
          userId: request.user.sub,
          innings: body.data.innings,
          over: body.data.over,
          bucket: body.data.bucket,
        });
        return reply.code(201).send({ prediction });
      } catch (err: unknown) {
        if (err instanceof PredictionError) {
          return reply.code(err.statusCode).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  app.get('/api/matches/:id/leaderboard', async (request, reply) => {
    const params = matchParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: 'Invalid match id',
        details: params.error.flatten().fieldErrors,
      });
    }

    const leaderboard = await service.getLeaderboard(params.data.id);
    return reply.code(200).send({ leaderboard });
  });
}
