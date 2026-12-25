import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  ChatMatchNotFoundError,
  ModerationError,
  RateLimitError,
  chatBodySchema,
  chatQuerySchema,
  chatService as defaultChatService,
  type ChatService,
} from '../services/chatService.js';

const matchParamsSchema = z.object({
  id: z.string().trim().min(1),
});

export interface ChatRoutesOptions {
  chatService?: ChatService;
}

export async function chatRoutes(
  app: FastifyInstance,
  options: ChatRoutesOptions = {},
): Promise<void> {
  const service = options.chatService ?? defaultChatService;

  app.get('/api/matches/:id/chat', async (request, reply) => {
    const params = matchParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: 'Invalid match id',
        details: params.error.flatten().fieldErrors,
      });
    }

    const query = chatQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({
        error: 'Invalid query parameters',
        details: query.error.flatten().fieldErrors,
      });
    }

    try {
      const messages = await service.getRecentMessages(
        params.data.id,
        query.data.limit,
      );
      return reply.code(200).send({ messages });
    } catch (err: unknown) {
      if (err instanceof ChatMatchNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post(
    '/api/matches/:id/chat',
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

      const body = chatBodySchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'Invalid request body',
          details: body.error.flatten().fieldErrors,
        });
      }

      try {
        const message = await service.postMessage({
          matchId: params.data.id,
          userId: request.user.sub,
          userName: request.user.name,
          text: body.data.text,
        });
        return reply.code(201).send({ message });
      } catch (err: unknown) {
        if (err instanceof ChatMatchNotFoundError) {
          return reply.code(404).send({ error: err.message });
        }
        if (err instanceof RateLimitError) {
          return reply.code(429).send({ error: err.message });
        }
        if (err instanceof ModerationError) {
          return reply.code(422).send({
            error: 'Message blocked by moderation',
            reason: err.reason,
          });
        }
        throw err;
      }
    },
  );
}
