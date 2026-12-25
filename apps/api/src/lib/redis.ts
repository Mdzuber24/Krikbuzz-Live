import { Redis } from '@upstash/redis';
import { env } from '../config/env.js';

let upstashClient: Redis | null = null;

export function getUpstashRedis(): Redis | null {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
    return null;
  }

  if (!upstashClient) {
    upstashClient = new Redis({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
    });
  }

  return upstashClient;
}
