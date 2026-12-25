import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  verifyAuthToken,
  type AuthTokenPayload,
  type UserRole,
} from '../utils/auth.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthTokenPayload;
  }
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const [scheme, token] = parts;
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const token = extractBearerToken(request.headers.authorization);
  if (!token) {
    await reply.code(401).send({ error: 'Unauthorized' });
    return;
  }

  try {
    request.user = verifyAuthToken(token);
  } catch {
    await reply.code(401).send({ error: 'Unauthorized' });
  }
}

export function requireRole(role: UserRole) {
  return async function roleGuard(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (!request.user) {
      await reply.code(401).send({ error: 'Unauthorized' });
      return;
    }

    if (request.user.role !== role) {
      await reply.code(403).send({ error: 'Forbidden' });
    }
  };
}
