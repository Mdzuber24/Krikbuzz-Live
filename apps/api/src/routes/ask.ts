import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AiMatchNotFoundError,
  aiService as defaultAiService,
  askBodySchema,
  type AiService,
} from '../services/aiService.js';

const matchParamsSchema = z.object({
  id: z.string().trim().min(1),
});

export interface AskRoutesOptions {
  aiService?: AiService;
}

export async function askRoutes(
  app: FastifyInstance,
  options: AskRoutesOptions = {},
): Promise<void> {
  const service = options.aiService ?? defaultAiService;

  app.post('/api/matches/:id/ask', async (request, reply) => {
    const params = matchParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: 'Invalid match id',
        details: params.error.flatten().fieldErrors,
      });
    }

    const body = askBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: 'Invalid request body',
        details: body.error.flatten().fieldErrors,
      });
    }

    try {
      const answer = await service.askMatch(params.data.id, body.data.question);
      return reply.code(200).send({ answer });
    } catch (err: unknown) {
      if (err instanceof AiMatchNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });
}
