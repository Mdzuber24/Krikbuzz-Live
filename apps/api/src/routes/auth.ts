import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../middleware/auth.js';
import {
  AuthError,
  authService as defaultAuthService,
  loginBodySchema,
  signupBodySchema,
  type AuthService,
} from '../services/auth.service.js';

export interface AuthRoutesOptions {
  authService?: AuthService;
}

export async function authRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions = {},
): Promise<void> {
  const service = options.authService ?? defaultAuthService;

  app.post('/api/auth/signup', async (request, reply) => {
    const parsed = signupBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid request body',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const result = await service.signup(parsed.data);
      return reply.code(201).send(result);
    } catch (err: unknown) {
      if (err instanceof AuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid request body',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const result = await service.login(parsed.data);
      return reply.code(200).send(result);
    } catch (err: unknown) {
      if (err instanceof AuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get(
    '/api/auth/me',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!request.user) {
        return reply.code(401).send({ error: 'Unauthorized' });
      }

      return reply.code(200).send({
        user: service.getCurrentUser(request.user),
      });
    },
  );
}
