import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { env } from './config/env.js';
import { askRoutes } from './routes/ask.js';
import { authRoutes } from './routes/auth.js';
import { chatRoutes } from './routes/chat.js';
import { healthRoutes } from './routes/health.routes.js';
import { matchRoutes } from './routes/matches.js';
import { predictionRoutes } from './routes/predictions.js';
import type { AiService } from './services/aiService.js';
import type { AuthService } from './services/auth.service.js';
import type { ChatService } from './services/chatService.js';
import type { MatchService } from './services/matchService.js';
import type { PredictionService } from './services/predictionService.js';

export function resolveCorsOrigin(rawCorsOrigin: string): true | string[] {
  const origins = rawCorsOrigin
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);

  return origins.length > 0 ? origins : true;
}

export interface BuildAppOptions {
  authService?: AuthService;
  matchService?: MatchService;
  predictionService?: PredictionService;
  chatService?: ChatService;
  aiService?: AiService;
  corsOrigin?: string;
}

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
  });

  await app.register(cors, {
    origin: resolveCorsOrigin(options.corsOrigin ?? env.CORS_ORIGIN),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  await app.register(healthRoutes);
  await app.register(authRoutes, { authService: options.authService });
  await app.register(matchRoutes, { matchService: options.matchService });
  await app.register(predictionRoutes, {
    predictionService: options.predictionService,
  });
  await app.register(chatRoutes, { chatService: options.chatService });
  await app.register(askRoutes, { aiService: options.aiService });

  return app;
}
