import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Ball, Match, Prediction } from '../db/schema.js';
import {
  REFUSAL_MESSAGE,
  createAiService,
  type AiCache,
  type AiGenerator,
  type AiRepository,
} from '../services/aiService.js';
import {
  createAuthService,
  type AuthRepository,
  type UserWithPassword,
} from '../services/auth.service.js';
import {
  createBallService,
  type BallCache,
  type BallRepository,
  type RecordBallInput,
} from '../services/ballService.js';
import {
  createChatService,
  type ChatMessagePayload,
  type ChatRateLimiter,
  type ChatRepository,
} from '../services/chatService.js';
import { createMatchService } from '../services/matchService.js';
import { createModerationService } from '../services/moderationService.js';
import {
  computePredictionPoints,
  createPredictionService,
  type LeaderboardEntry,
  type PredictionRepository,
} from '../services/predictionService.js';
import { createSimulator } from '../services/simulator.js';
import { hashPassword } from '../utils/auth.js';

describe('Krikbuzz Live full API contract', () => {
  let app: FastifyInstance;
  let usersByEmail: Map<string, UserWithPassword>;
  let storedBalls: Ball[];
  let storedPredictions: Prediction[];
  let storedChat: ChatMessagePayload[];
  let matchState: Match;

  beforeAll(async () => {
    matchState = {
      id: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      oversLimit: 5,
      cycleId: 1,
      status: 'live',
      createdAt: new Date(),
    };

    usersByEmail = new Map();
    storedBalls = [];
    storedPredictions = [];
    storedChat = [];

    const adminRecord: UserWithPassword = {
      id: randomUUID(),
      email: 'admin@krikbuzz.live',
      passwordHash: await hashPassword('AdminPass123!'),
      name: 'Admin',
      role: 'admin',
    };
    usersByEmail.set(adminRecord.email, adminRecord);

    const authRepo: AuthRepository = {
      async findUserByEmail(email) {
        return usersByEmail.get(email) ?? null;
      },
      async createUser(input) {
        if (usersByEmail.has(input.email)) {
          throw Object.assign(new Error('duplicate email'), { code: '23505' });
        }
        const rec: UserWithPassword = {
          id: randomUUID(),
          email: input.email,
          passwordHash: input.passwordHash,
          name: input.name,
          role: input.role,
        };
        usersByEmail.set(rec.email, rec);
        return { id: rec.id, email: rec.email, name: rec.name, role: rec.role };
      },
    };

    let nextBallId = 1;
    const ballRepo: BallRepository = {
      async listMatches() {
        return [{ ...matchState }];
      },
      async getMatchById(id) {
        return id === matchState.id ? { ...matchState } : null;
      },
      async updateMatchCycle(id, cycleId) {
        if (id === matchState.id) {
          matchState = { ...matchState, cycleId };
        }
      },
      async insertNextBall(matchId: string, input: RecordBallInput): Promise<Ball> {
        const maxSeq = storedBalls
          .filter((b) => b.matchId === matchId)
          .reduce((max, b) => Math.max(max, b.seq), 0);
        const ball: Ball = {
          id: nextBallId++,
          matchId,
          cycleId: input.cycleId,
          seq: maxSeq + 1,
          innings: input.innings,
          overNum: input.overNum,
          legalBallInOver: input.legalBallInOver,
          isLegal: input.isLegal,
          runsBatter: input.runsBatter,
          runsExtras: input.runsExtras,
          extraType: input.extraType,
          isWicket: input.isWicket,
          wicketType: input.wicketType,
          striker: input.striker,
          nonStriker: input.nonStriker,
          bowler: input.bowler,
          commentary: input.commentary ?? null,
          createdAt: new Date(),
        };
        storedBalls.push(ball);
        return ball;
      },
      async getBallsSince(matchId, sinceSeq) {
        return storedBalls
          .filter((b) => b.matchId === matchId && b.seq > sinceSeq)
          .sort((a, b) => a.seq - b.seq);
      },
      async getBallsForCycle(matchId, cycleId) {
        return storedBalls
          .filter((b) => b.matchId === matchId && b.cycleId === cycleId)
          .sort((a, b) => a.seq - b.seq);
      },
    };

    const noopBallCache: BallCache = {
      async append() {},
      async getSince() {
        return null;
      },
    };

    const ballService = createBallService(ballRepo, noopBallCache, {
      aiHooks: null,
    });
    // Deterministic rng = 0.75 => always legal FOUR (4 runs).
    const simulator = createSimulator({
      ballService,
      rng: () => 0.75,
    });

    const predRepo: PredictionRepository = {
      async getMatchById(id) {
        return id === matchState.id ? { ...matchState } : null;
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
          throw Object.assign(new Error('duplicate prediction'), {
            code: '23505',
          });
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
        let count = 0;
        for (const pred of storedPredictions) {
          if (
            pred.matchId === matchId &&
            pred.cycleId === cycleId &&
            pred.innings === innings &&
            pred.overNum === overNum
          ) {
            pred.pointsAwarded = computePredictionPoints(actualRuns, pred.bucket);
            count += 1;
          }
        }
        return count;
      },
      async getLeaderboard(matchId): Promise<LeaderboardEntry[]> {
        const map = new Map<string, LeaderboardEntry>();
        const usersById = new Map(
          Array.from(usersByEmail.values()).map((u) => [u.id, u]),
        );
        for (const pred of storedPredictions) {
          if (pred.matchId !== matchId) continue;
          const existing = map.get(pred.userId) ?? {
            rank: 0,
            userId: pred.userId,
            name: usersById.get(pred.userId)?.name ?? 'Fan',
            points: 0,
            correctPredictions: 0,
          };
          existing.points += pred.pointsAwarded ?? 0;
          if (pred.pointsAwarded === 10) existing.correctPredictions += 1;
          map.set(pred.userId, existing);
        }
        return Array.from(map.values())
          .sort((a, b) => b.points - a.points)
          .map((e, idx) => ({ ...e, rank: idx + 1 }));
      },
    };

    const chatRepo: ChatRepository = {
      async getMatchById(id) {
        return id === matchState.id ? { ...matchState } : null;
      },
      async insertMessage(input) {
        const msg: ChatMessagePayload = {
          id: storedChat.length + 1,
          userId: input.userId,
          userName: input.userName,
          text: input.text,
          createdAt: new Date().toISOString(),
        };
        storedChat.push(msg);
        return msg;
      },
      async getRecentMessages(_matchId, limit) {
        return storedChat.slice(-limit);
      },
    };

    const rlBuckets = new Map<string, number[]>();
    const rateLimiter: ChatRateLimiter = {
      async consume(userId) {
        const now = Date.now();
        const kept = (rlBuckets.get(userId) ?? []).filter((ts) => ts > now - 10_000);
        if (kept.length >= 5) return false;
        kept.push(now);
        rlBuckets.set(userId, kept);
        return true;
      },
    };

    const aiRepo: AiRepository = {
      async getMatchById(id) {
        return id === matchState.id ? { ...matchState } : null;
      },
      async getBallsForCycle(matchId, cycleId) {
        return storedBalls.filter(
          (b) => b.matchId === matchId && b.cycleId === cycleId,
        );
      },
      async saveBallCommentary(ballId, commentary) {
        const found = storedBalls.find((b) => b.id === ballId);
        if (found) found.commentary = commentary;
      },
    };

    const aiCacheMap = new Map<string, string>();
    const aiCache: AiCache = {
      async get(key) {
        return aiCacheMap.get(key) ?? null;
      },
      async set(key, value) {
        aiCacheMap.set(key, value);
      },
    };

    const aiGenerator: AiGenerator = {
      async generateCommentary() {
        return null;
      },
      async generateInningsSummary() {
        return null;
      },
      async answerQuestion() {
        return null;
      },
    };

    app = await buildApp({
      authService: createAuthService(authRepo),
      matchService: createMatchService(ballService, simulator),
      predictionService: createPredictionService({
        repo: predRepo,
        publishEvent: async () => {},
      }),
      chatService: createChatService({
        repo: chatRepo,
        rateLimiter,
        moderation: createModerationService({ apiKey: '' }),
        publishEvent: async () => {},
      }),
      aiService: createAiService({
        repo: aiRepo,
        cache: aiCache,
        generator: aiGenerator,
        publishEvent: async () => {},
      }),
    });

    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('satisfies every required HTTP endpoint in the API contract', async () => {
    // 1. Health check
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });

    // 2. Signup ignores role: "admin" and Login issues Bearer token
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'contract.fan@example.com',
        password: 'Password123!',
        name: 'Contract Fan',
        role: 'admin',
      },
    });
    expect(signup.statusCode).toBe(201);
    const signupBody = signup.json<{
      token: string;
      user: { id: string; email: string; name: string; role: string };
    }>();
    expect(signupBody.user.role).toBe('fan');

    const fanLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'contract.fan@example.com',
        password: 'Password123!',
      },
    });
    expect(fanLogin.statusCode).toBe(200);
    const fanToken = fanLogin.json<{ token: string }>().token;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'admin@krikbuzz.live',
        password: 'AdminPass123!',
      },
    });
    expect(adminLogin.statusCode).toBe(200);
    const adminToken = adminLogin.json<{ token: string }>().token;

    // 3. Predictions before over 1 starts: 201 first time, 409 duplicate
    const pred1 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fanToken}` },
      payload: { innings: 1, over: 1, bucket: '6-10' },
    });
    expect(pred1.statusCode).toBe(201);

    const predDup = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${fanToken}` },
      payload: { innings: 1, over: 1, bucket: '0-5' },
    });
    expect(predDup.statusCode).toBe(409);

    // 4. Simulate: 401 unauth, 403 as fan, 201 as admin
    const simUnauth = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
    });
    expect(simUnauth.statusCode).toBe(401);

    const simFan = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(simFan.statusCode).toBe(403);

    const simAdmin1 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(simAdmin1.statusCode).toBe(201);

    const simAdmin2 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(simAdmin2.statusCode).toBe(201);

    // 5. Over 1 has now started -> new fan prediction returns 409
    const otherSignup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        email: 'late.fan@example.com',
        password: 'Password123!',
        name: 'Late Fan',
      },
    });
    const lateFanToken = otherSignup.json<{ token: string }>().token;
    const predStarted = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/predictions',
      headers: { authorization: `Bearer ${lateFanToken}` },
      payload: { innings: 1, over: 1, bucket: '11+' },
    });
    expect(predStarted.statusCode).toBe(409);

    // 6. GET /api/matches/demo/balls?since=0 -> strictly ascending seq
    const ballsRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo/balls?since=0',
    });
    expect(ballsRes.statusCode).toBe(200);
    const seqs = ballsRes.json<{ balls: Ball[] }>().balls.map((b) => b.seq);
    expect(seqs).toEqual([1, 2]);
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    }

    // 7. GET /api/matches/demo/leaderboard -> valid array
    const lbRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo/leaderboard',
    });
    expect(lbRes.statusCode).toBe(200);
    expect(Array.isArray(lbRes.json<{ leaderboard: unknown[] }>().leaderboard)).toBe(
      true,
    );

    // 8. Chat: 422 on abusive text, 429 on 6th message within 10s
    const abusive = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${lateFanToken}` },
      payload: { text: 'I will kill you' },
    });
    expect(abusive.statusCode).toBe(422);

    for (let i = 1; i <= 5; i += 1) {
      const okMsg = await app.inject({
        method: 'POST',
        url: '/api/matches/demo/chat',
        headers: { authorization: `Bearer ${fanToken}` },
        payload: { text: `Great boundary #${i}` },
      });
      expect(okMsg.statusCode).toBe(201);
    }

    const rateLimited = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/chat',
      headers: { authorization: `Bearer ${fanToken}` },
      payload: { text: 'Message 6 in 10s' },
    });
    expect(rateLimited.statusCode).toBe(429);

    // 9. Ask the Match: grounded answer + explicit weather refusal
    const topScorer = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'Who is the top scorer?' },
    });
    expect(topScorer.statusCode).toBe(200);
    const topAnswer = topScorer.json<{ answer: string }>().answer;
    expect(topAnswer).toContain('Rohit Sharma');
    expect(topAnswer).toContain('8 runs');

    const weather = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'What is the weather at the stadium?' },
    });
    expect(weather.statusCode).toBe(200);
    expect(weather.json<{ answer: string }>().answer).toBe(REFUSAL_MESSAGE);
  });
});
