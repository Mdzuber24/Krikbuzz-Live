import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Ball, Match, Prediction } from '../db/schema.js';
import {
  createChatService,
  type ChatMessagePayload,
  type ChatRateLimiter,
  type ChatRepository,
} from '../services/chatService.js';
import { createModerationService } from '../services/moderationService.js';
import {
  computePredictionPoints,
  createPredictionService,
  getBucketForRuns,
  type LeaderboardEntry,
  type PredictionRepository,
} from '../services/predictionService.js';
import { signAuthToken } from '../utils/auth.js';
import type { WsEvent } from '../ws/hub.js';

function createInMemoryPredictionRepo(
  initialMatch: Match,
  userNames: Record<string, string>,
) {
  let matchState: Match = { ...initialMatch };
  const storedBalls: Ball[] = [];
  const storedPredictions: Prediction[] = [];

  const repo: PredictionRepository = {
    async getMatchById(matchId) {
      return matchId === matchState.id ? { ...matchState } : null;
    },
    async getCycleBalls(matchId, cycleId) {
      return storedBalls.filter(
        (b) => b.matchId === matchId && b.cycleId === cycleId,
      );
    },
    async hasBallForOver(matchId, cycleId, innings, overNum) {
      return storedBalls.some(
        (b) =>
          b.matchId === matchId &&
          b.cycleId === cycleId &&
          b.innings === innings &&
          b.overNum === overNum,
      );
    },
    async insertPrediction(input) {
      const dup = storedPredictions.some(
        (p) =>
          p.matchId === input.matchId &&
          p.cycleId === input.cycleId &&
          p.userId === input.userId &&
          p.innings === input.innings &&
          p.overNum === input.overNum,
      );
      if (dup) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      const row: Prediction = {
        id: randomUUID(),
        matchId: input.matchId,
        cycleId: input.cycleId,
        userId: input.userId,
        innings: input.innings,
        overNum: input.overNum,
        bucket: input.bucket,
        pointsAwarded: null,
        createdAt: new Date(),
      };
      storedPredictions.push(row);
      return row;
    },
    async scoreOverPredictions(matchId, cycleId, innings, overNum, actualRuns) {
      let updated = 0;
      for (const pred of storedPredictions) {
        if (
          pred.matchId === matchId &&
          pred.cycleId === cycleId &&
          pred.innings === innings &&
          pred.overNum === overNum
        ) {
          pred.pointsAwarded = computePredictionPoints(actualRuns, pred.bucket);
          updated += 1;
        }
      }
      return updated;
    },
    async getLeaderboard(matchId): Promise<LeaderboardEntry[]> {
      const agg = new Map<
        string,
        { userId: string; name: string; points: number; correctPredictions: number }
      >();
      for (const pred of storedPredictions) {
        if (pred.matchId !== matchId) continue;
        const entry = agg.get(pred.userId) ?? {
          userId: pred.userId,
          name: userNames[pred.userId] ?? 'Fan',
          points: 0,
          correctPredictions: 0,
        };
        entry.points += pred.pointsAwarded ?? 0;
        if (pred.pointsAwarded === 10) {
          entry.correctPredictions += 1;
        }
        agg.set(pred.userId, entry);
      }
      return Array.from(agg.values())
        .sort(
          (a, b) =>
            b.points - a.points ||
            b.correctPredictions - a.correctPredictions ||
            a.name.localeCompare(b.name),
        )
        .map((e, idx) => ({ rank: idx + 1, ...e }));
    },
  };

  return {
    repo,
    storedBalls,
    storedPredictions,
    reset() {
      matchState = { ...initialMatch };
      storedBalls.length = 0;
      storedPredictions.length = 0;
    },
  };
}

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq'>): Ball {
  return {
    id: overrides.seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    overNum: 1,
    legalBallInOver: 1,
    isLegal: true,
    runsBatter: 1,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    striker: 'Rohit Sharma',
    nonStriker: 'Yashasvi Jaiswal',
    bowler: 'Mitchell Starc',
    commentary: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function createInMemoryChatRepo(match: Match) {
  const messages: ChatMessagePayload[] = [];
  let nextId = 1;

  const repo: ChatRepository = {
    async getMatchById(matchId) {
      return matchId === match.id ? match : null;
    },
    async insertMessage(input) {
      const msg: ChatMessagePayload = {
        id: nextId++,
        userId: input.userId,
        userName: input.userName,
        text: input.text,
        createdAt: new Date().toISOString(),
      };
      messages.push(msg);
      return msg;
    },
    async getRecentMessages(_matchId, limit) {
      return messages.slice(-limit);
    },
  };

  return { repo, messages };
}

function createInMemoryRateLimiter(max = 5, windowMs = 10_000): ChatRateLimiter {
  const buckets = new Map<string, number[]>();
  return {
    async consume(userId) {
      const now = Date.now();
      const kept = (buckets.get(userId) ?? []).filter((ts) => ts > now - windowMs);
      if (kept.length >= max) {
        buckets.set(userId, kept);
        return false;
      }
      kept.push(now);
      buckets.set(userId, kept);
      return true;
    },
  };
}

describe('prediction scoring boundaries (10 / 3 / 0)', () => {
  it('maps boundary run totals accurately across 5 vs 6 vs 10 vs 11', () => {
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');
    expect(getBucketForRuns(36)).toBe('11+');

    // Actual = 5 ('0-5', idx 0)
    expect(computePredictionPoints(5, '0-5')).toBe(10);
    expect(computePredictionPoints(5, '6-10')).toBe(3);
    expect(computePredictionPoints(5, '11+')).toBe(0);

    // Actual = 6 ('6-10', idx 1)
    expect(computePredictionPoints(6, '0-5')).toBe(3);
    expect(computePredictionPoints(6, '6-10')).toBe(10);
    expect(computePredictionPoints(6, '11+')).toBe(3);

    // Actual = 10 ('6-10', idx 1)
    expect(computePredictionPoints(10, '0-5')).toBe(3);
    expect(computePredictionPoints(10, '6-10')).toBe(10);
    expect(computePredictionPoints(10, '11+')).toBe(3);

    // Actual = 11 ('11+', idx 2)
    expect(computePredictionPoints(11, '0-5')).toBe(0);
    expect(computePredictionPoints(11, '6-10')).toBe(3);
    expect(computePredictionPoints(11, '11+')).toBe(10);
  });
});

describe('predictions & chat routes (M4 + M5)', () => {
  const demoMatch: Match = {
    id: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    oversLimit: 5,
    cycleId: 1,
    status: 'live',
    createdAt: new Date(),
  };

  let app: FastifyInstance;
  let predStore: ReturnType<typeof createInMemoryPredictionRepo>;
  let predService: ReturnType<typeof createPredictionService>;
  let chatStore: ReturnType<typeof createInMemoryChatRepo>;
  let publishedEvents: WsEvent[];
  let fan1Token: string;
  let fan2Token: string;
  let fan3Token: string;

  beforeAll(async () => {
    publishedEvents = [];
    const publishEvent = async (_matchId: string, event: WsEvent) => {
      publishedEvents.push(event);
    };

    predStore = createInMemoryPredictionRepo(demoMatch, {
      'u-1': 'Alice',
      'u-2': 'Bob',
      'u-3': 'Carol',
    });
    predService = createPredictionService({
      repo: predStore.repo,
      publishEvent,
    });

    chatStore = createInMemoryChatRepo(demoMatch);
    const moderation = createModerationService({ apiKey: '' });
    const chatService = createChatService({
      repo: chatStore.repo,
      rateLimiter: createInMemoryRateLimiter(5, 10_000),
      moderation,
      publishEvent,
    });

    app = await buildApp({ predictionService: predService, chatService });
    await app.ready();

    fan1Token = signAuthToken({
      sub: 'u-1',
      role: 'fan',
      email: 'alice@example.com',
      name: 'Alice',
    });
    fan2Token = signAuthToken({
      sub: 'u-2',
      role: 'fan',
      email: 'bob@example.com',
      name: 'Bob',
    });
    fan3Token = signAuthToken({
      sub: 'u-3',
      role: 'fan',
      email: 'carol@example.com',
      name: 'Carol',
    });
  });

  beforeEach(() => {
    predStore.reset();
    chatStore.messages.length = 0;
    publishedEvents.length = 0;
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects duplicate predictions (409), rejects started overs (409), and scores + broadcasts leaderboard on over completion', async () => {
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(unauth.statusCode).toBe(401);

    const invalidBucket = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { innings: 1, over: 1, bucket: '99+' },
    });
    expect(invalidBucket.statusCode).toBe(400);

    // Alice predicts 6-10, Bob predicts 0-5, Carol predicts 11+ for Innings 1 Over 1.
    const p1 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(p1.statusCode).toBe(201);

    const p2 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan2Token}` },
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    expect(p2.statusCode).toBe(201);

    const p3 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan3Token}` },
      payload: { innings: 1, over: 1, bucket: '11+' },
    });
    expect(p3.statusCode).toBe(201);

    // Duplicate prediction rejected with 409.
    const dup = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    expect(dup.statusCode).toBe(409);

    // Record first ball of over 1 => over 1 is now locked!
    predStore.storedBalls.push(
      makeBall({ seq: 1, legalBallInOver: 1, runsBatter: 1 }),
    );

    const latePred = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(latePred.statusCode).toBe(409);

    // Complete over 1 with total 5 runs (1 + 1 + 1 + 1 + 1 + 0 = 5 => bucket '0-5').
    const ball6 = makeBall({ seq: 6, legalBallInOver: 6, runsBatter: 0 });
    predStore.storedBalls.push(
      makeBall({ seq: 2, legalBallInOver: 2, runsBatter: 1 }),
      makeBall({ seq: 3, legalBallInOver: 3, runsBatter: 1 }),
      makeBall({ seq: 4, legalBallInOver: 4, runsBatter: 1 }),
      makeBall({ seq: 5, legalBallInOver: 5, runsBatter: 1 }),
      ball6,
    );

    await predService.handleBallRecorded(ball6);

    const lbRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo/leaderboard',
    });
    expect(lbRes.statusCode).toBe(200);
    const lb = lbRes.json<{ leaderboard: LeaderboardEntry[] }>().leaderboard;

    expect(lb).toEqual([
      { rank: 1, userId: 'u-2', name: 'Bob', points: 10, correctPredictions: 1 },
      { rank: 2, userId: 'u-1', name: 'Alice', points: 3, correctPredictions: 0 },
      { rank: 3, userId: 'u-3', name: 'Carol', points: 0, correctPredictions: 0 },
    ]);

    expect(publishedEvents).toEqual([
      { type: 'leaderboard', matchId: 'demo', leaderboard: lb },
    ]);
  });

  it('rejects predictions for a completed innings (innings < currentInnings) with 409', async () => {
    // Move match into innings 2 by placing one ball in innings 2.
    predStore.storedBalls.push(
      makeBall({ seq: 1, innings: 2, overNum: 1, legalBallInOver: 1, runsBatter: 4 }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { innings: 1, over: 5, bucket: '6-10' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('blocks abusive chat messages with 422 without persisting or broadcasting and rate-limits at >5/10s with 429', async () => {
    const abusive = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${fan2Token}` },
      payload: { text: 'I will kill you after the match' },
    });
    expect(abusive.statusCode).toBe(422);
    expect(chatStore.messages).toHaveLength(0);
    expect(publishedEvents).toHaveLength(0);

    // Normal cricket banter is allowed (up to 5 messages in 10s per user).
    for (let i = 1; i <= 5; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/matches/demo/chat',
        headers: { authorization: `Bearer ${fan1Token}` },
        payload: { text: `Destroy the stumps! Msg ${i}` },
      });
      expect(res.statusCode).toBe(201);
    }

    // 6th message within 10s returns 429.
    const limited = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${fan1Token}` },
      payload: { text: 'One too many!' },
    });
    expect(limited.statusCode).toBe(429);

    const historyRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo/chat?limit=50',
    });
    expect(historyRes.statusCode).toBe(200);
    expect(historyRes.json<{ messages: ChatMessagePayload[] }>().messages).toHaveLength(5);
    expect(publishedEvents.filter((e) => e.type === 'chat')).toHaveLength(5);
  });

  it('moderation falls back gracefully when Gemini times out', async () => {
    const slowMod = createModerationService({
      timeoutMs: 30,
      llmClassifier: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ abusive: true, reason: 'late' }), 200);
        }),
    });

    await expect(slowMod.moderate('What a cover drive!')).resolves.toEqual({
      allowed: true,
    });
    await expect(slowMod.moderate('you are an idiot')).resolves.toMatchObject({
      allowed: false,
    });
  });
});
