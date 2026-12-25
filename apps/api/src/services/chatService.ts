import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ensureRedisConnected } from '../db/redis.js';
import { chatMessages, matches, users, type Match } from '../db/schema.js';
import {
  moderationService as defaultModerationService,
  type ModerationService,
} from './moderationService.js';
import {
  publishRealtimeEvent,
  type RealtimePublisher,
} from './realtimeBus.js';

export const CHAT_RATE_LIMIT_MAX = 5;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;
export const CHAT_RATE_LIMIT_TTL_SECONDS = 10;

export const chatBodySchema = z.object({
  text: z.string().trim().min(1).max(500),
});

export const chatQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface ChatMessagePayload {
  id: number;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export class RateLimitError extends Error {
  readonly statusCode = 429;

  constructor(
    message = 'Rate limit exceeded: max 5 messages per 10 seconds',
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export class ModerationError extends Error {
  readonly statusCode = 422;
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = 'ModerationError';
    this.reason = reason;
  }
}

export class ChatMatchNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(matchId: string) {
    super(`Match "${matchId}" not found`);
    this.name = 'ChatMatchNotFoundError';
  }
}

export interface ChatRateLimiter {
  consume(userId: string): Promise<boolean>;
}

export function createRedisChatRateLimiter(): ChatRateLimiter {
  const memoryBuckets = new Map<string, number[]>();

  function consumeInMemory(userId: string, now: number): boolean {
    const windowStart = now - CHAT_RATE_LIMIT_WINDOW_MS;
    const entries = (memoryBuckets.get(userId) ?? []).filter(
      (ts) => ts > windowStart,
    );
    if (entries.length >= CHAT_RATE_LIMIT_MAX) {
      memoryBuckets.set(userId, entries);
      return false;
    }
    entries.push(now);
    memoryBuckets.set(userId, entries);
    return true;
  }

  return {
    async consume(userId: string): Promise<boolean> {
      const now = Date.now();
      const redis = await ensureRedisConnected();
      if (!redis) {
        return consumeInMemory(userId, now);
      }

      try {
        const key = `chat:rl:${userId}`;
        const windowStart = now - CHAT_RATE_LIMIT_WINDOW_MS;

        await redis.zremrangebyscore(key, 0, windowStart);
        const count = await redis.zcard(key);
        if (count >= CHAT_RATE_LIMIT_MAX) {
          return false;
        }

        const member = `${now}:${randomUUID()}`;
        const pipeline = redis.pipeline();
        pipeline.zadd(key, now, member);
        pipeline.expire(key, CHAT_RATE_LIMIT_TTL_SECONDS);
        await pipeline.exec();
        return true;
      } catch {
        return consumeInMemory(userId, now);
      }
    },
  };
}

export interface ChatRepository {
  getMatchById(matchId: string): Promise<Match | null>;
  insertMessage(input: {
    matchId: string;
    userId: string;
    userName: string;
    text: string;
  }): Promise<ChatMessagePayload>;
  getRecentMessages(
    matchId: string,
    limit: number,
  ): Promise<ChatMessagePayload[]>;
}

export const drizzleChatRepository: ChatRepository = {
  async getMatchById(matchId: string): Promise<Match | null> {
    const [row] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    return row ?? null;
  },

  async insertMessage(input): Promise<ChatMessagePayload> {
    const [inserted] = await db
      .insert(chatMessages)
      .values({
        matchId: input.matchId,
        userId: input.userId,
        text: input.text,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to store chat message');
    }

    return {
      id: inserted.id,
      userId: inserted.userId,
      userName: input.userName,
      text: inserted.text,
      createdAt: inserted.createdAt.toISOString(),
    };
  },

  async getRecentMessages(
    matchId: string,
    limit: number,
  ): Promise<ChatMessagePayload[]> {
    const rows = await db
      .select({
        id: chatMessages.id,
        userId: chatMessages.userId,
        userName: users.name,
        text: chatMessages.text,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .innerJoin(users, eq(chatMessages.userId, users.id))
      .where(eq(chatMessages.matchId, matchId))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
      .limit(limit);

    return rows.reverse().map((row) => ({
      id: row.id,
      userId: row.userId,
      userName: row.userName,
      text: row.text,
      createdAt: row.createdAt.toISOString(),
    }));
  },
};

export interface PostChatMessageInput {
  matchId: string;
  userId: string;
  userName: string;
  text: string;
}

export interface ChatService {
  postMessage(input: PostChatMessageInput): Promise<ChatMessagePayload>;
  getRecentMessages(
    matchId: string,
    limit?: number,
  ): Promise<ChatMessagePayload[]>;
}

export interface CreateChatServiceOptions {
  repo?: ChatRepository;
  rateLimiter?: ChatRateLimiter;
  moderation?: ModerationService;
  publishEvent?: RealtimePublisher;
}

export function createChatService(
  options: CreateChatServiceOptions = {},
): ChatService {
  const repo = options.repo ?? drizzleChatRepository;
  const rateLimiter = options.rateLimiter ?? createRedisChatRateLimiter();
  const moderation = options.moderation ?? defaultModerationService;
  const publishEvent = options.publishEvent ?? publishRealtimeEvent;

  return {
    async postMessage(
      input: PostChatMessageInput,
    ): Promise<ChatMessagePayload> {
      const match = await repo.getMatchById(input.matchId);
      if (!match) {
        throw new ChatMatchNotFoundError(input.matchId);
      }

      const allowedByRateLimit = await rateLimiter.consume(input.userId);
      if (!allowedByRateLimit) {
        throw new RateLimitError();
      }

      const trimmedText = input.text.trim();
      const modResult = await moderation.moderate(trimmedText);
      if (!modResult.allowed) {
        throw new ModerationError(
          modResult.reason ?? 'Message violates chat guidelines',
        );
      }

      const message = await repo.insertMessage({
        matchId: match.id,
        userId: input.userId,
        userName: input.userName,
        text: trimmedText,
      });

      await publishEvent(match.id, {
        type: 'chat',
        matchId: match.id,
        message,
      });

      return message;
    },

    async getRecentMessages(
      matchId: string,
      limit = 50,
    ): Promise<ChatMessagePayload[]> {
      const match = await repo.getMatchById(matchId);
      if (!match) {
        throw new ChatMatchNotFoundError(matchId);
      }

      return repo.getRecentMessages(match.id, limit);
    },
  };
}

export const chatService: ChatService = createChatService();
