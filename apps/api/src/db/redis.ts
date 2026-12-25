import { Redis, type RedisOptions } from 'ioredis';
import { env } from '../config/env.js';

let redisClient: Redis | null = null;

function isTlsRedisUrl(url: string): boolean {
  return /^rediss:\/\//i.test(url.trim());
}

function buildRedisOptions(forPubSub: boolean): RedisOptions {
  const useTls = isTlsRedisUrl(env.REDIS_URL);

  return {
    lazyConnect: true,
    // Managed Redis (e.g. Upstash) Pub/Sub connections require null to avoid crashing on reconnect.
    maxRetriesPerRequest: forPubSub ? null : 1,
    enableOfflineQueue: false,
    enableReadyCheck: !forPubSub,
    family: 0,
    ...(useTls ? { tls: {} } : {}),
    retryStrategy: (times: number) => Math.min(times * 250, 3000),
  };
}

export function getRedisClient(): Redis {
  if (!redisClient) {
    redisClient = new Redis(env.REDIS_URL, buildRedisOptions(false));

    // Prevent unhandled error events when Redis is temporarily unreachable.
    redisClient.on('error', () => {
      // Callers gracefully fall back to PostgreSQL.
    });
  }

  return redisClient;
}

export async function ensureRedisConnected(): Promise<Redis | null> {
  const client = getRedisClient();
  if (client.status === 'ready') {
    return client;
  }

  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    return getRedisClient().status === 'ready' ? client : null;
  } catch {
    return null;
  }
}

export function createPubSubRedisClient(): Redis {
  const client = new Redis(env.REDIS_URL, buildRedisOptions(true));

  client.on('error', () => {
    // Pub/Sub callers gracefully fall back to local fan-out when Redis is unreachable.
  });

  return client;
}

export async function closeRedis(): Promise<void> {
  if (!redisClient) return;
  const client = redisClient;
  redisClient = null;
  try {
    if (client.status === 'ready' || client.status === 'connecting') {
      await client.quit();
    } else {
      client.disconnect();
    }
  } catch {
    client.disconnect();
  }
}
