import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Ball, Match } from '../db/schema.js';
import {
  ASK_CACHE_TTL_SECONDS,
  REFUSAL_MESSAGE,
  buildAskCacheKey,
  createAiService,
  type AiCache,
  type AiGenerator,
  type AiRepository,
} from '../services/aiService.js';
import {
  createBallService,
  type BallCache,
  type BallRepository,
  type RecordBallInput,
} from '../services/ballService.js';
import { computeScorecard } from '../services/cricketEngine.js';
import type { WsEvent } from '../ws/hub.js';

function makeBall(overrides: Partial<Ball> & Pick<Ball, 'seq'>): Ball {
  return {
    id: overrides.seq,
    matchId: 'demo',
    cycleId: 1,
    innings: 1,
    overNum: 1,
    legalBallInOver: 1,
    isLegal: true,
    runsBatter: 0,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    striker: 'Rohit Sharma',
    nonStriker: 'Virat Kohli',
    bowler: 'Mitchell Starc',
    commentary: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('AI commentary, innings summary, and Ask the Match (M6 + G2)', () => {
  const demoMatch: Match = {
    id: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    oversLimit: 1,
    cycleId: 1,
    status: 'live',
    createdAt: new Date(),
  };

  let app: FastifyInstance;
  let storedBalls: Ball[];
  let savedCommentaries: Map<number, string>;
  let cacheStore: Map<string, { value: string; ttl: number }>;
  let publishedEvents: WsEvent[];
  let generatorCalls: { commentary: number; summary: number; ask: number };

  beforeAll(async () => {
    storedBalls = [];
    savedCommentaries = new Map();
    cacheStore = new Map();
    publishedEvents = [];
    generatorCalls = { commentary: 0, summary: 0, ask: 0 };

    const repo: AiRepository = {
      async getMatchById(matchId) {
        return matchId === demoMatch.id ? demoMatch : null;
      },
      async getBallsForCycle(matchId, cycleId) {
        return storedBalls
          .filter((b) => b.matchId === matchId && b.cycleId === cycleId)
          .sort((a, b) => a.seq - b.seq);
      },
      async saveBallCommentary(ballId, commentary) {
        savedCommentaries.set(ballId, commentary);
        const found = storedBalls.find((b) => b.id === ballId);
        if (found) found.commentary = commentary;
      },
    };

    const cache: AiCache = {
      async get(key) {
        return cacheStore.get(key)?.value ?? null;
      },
      async set(key, value, ttl) {
        cacheStore.set(key, { value, ttl });
      },
    };

    const generator: AiGenerator = {
      async generateCommentary() {
        generatorCalls.commentary += 1;
        return null; // Exercise grounded template fallback.
      },
      async generateInningsSummary() {
        generatorCalls.summary += 1;
        return null; // Exercise grounded 3-highlight fallback.
      },
      async answerQuestion() {
        generatorCalls.ask += 1;
        return null; // Exercise deterministic zero-hallucination snapshot fallback.
      },
    };

    const aiSvc = createAiService({
      repo,
      cache,
      generator,
      publishEvent: async (_matchId, event) => {
        publishedEvents.push(event);
      },
    });

    app = await buildApp({ aiService: aiSvc });
    await app.ready();

    // Keep reference on test instance via helper calls below.
    aiServiceRef = aiSvc;
  });

  let aiServiceRef: ReturnType<typeof createAiService>;

  beforeEach(() => {
    storedBalls.length = 0;
    savedCommentaries.clear();
    cacheStore.clear();
    publishedEvents.length = 0;
    generatorCalls = { commentary: 0, summary: 0, ask: 0 };

    // Seed exact match state: Virat Kohli top scorer with 18 runs off 4 balls.
    storedBalls.push(
      makeBall({ seq: 1, legalBallInOver: 1, striker: 'Rohit Sharma', nonStriker: 'Virat Kohli', runsBatter: 2 }),
      makeBall({ seq: 2, legalBallInOver: 2, striker: 'Virat Kohli', nonStriker: 'Rohit Sharma', runsBatter: 4 }),
      makeBall({ seq: 3, legalBallInOver: 3, striker: 'Virat Kohli', nonStriker: 'Rohit Sharma', runsBatter: 6 }),
      makeBall({ seq: 4, legalBallInOver: 4, striker: 'Virat Kohli', nonStriker: 'Rohit Sharma', runsBatter: 4 }),
      makeBall({ seq: 5, legalBallInOver: 5, striker: 'Virat Kohli', nonStriker: 'Rohit Sharma', runsBatter: 4 }),
      makeBall({ seq: 6, legalBallInOver: 6, striker: 'Rohit Sharma', nonStriker: 'Virat Kohli', runsBatter: 0, isWicket: true, wicketType: 'bowled' }),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers "Who is the top scorer?" with exact DB numbers and refuses stadium weather', async () => {
    const topScorerRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'Who is the top scorer?' },
    });

    expect(topScorerRes.statusCode).toBe(200);
    const answer = topScorerRes.json<{ answer: string }>().answer;
    expect(answer).toContain('Virat Kohli');
    expect(answer).toContain('18 runs');
    expect(answer).toContain('4 balls');

    // Second identical (normalized) question hits Redis cache with 60s TTL.
    const cacheKey = buildAskCacheKey('demo', 6, '  WHO IS the top scorer? ');
    expect(cacheStore.get(cacheKey)?.ttl).toBe(ASK_CACHE_TTL_SECONDS);

    const cachedRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: '  WHO IS the top scorer? ' },
    });
    expect(cachedRes.statusCode).toBe(200);
    expect(cachedRes.json<{ answer: string }>().answer).toBe(answer);
    expect(generatorCalls.ask).toBe(1);

    const weatherRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: 'What is the weather at the stadium?' },
    });
    expect(weatherRes.statusCode).toBe(200);
    expect(weatherRes.json<{ answer: string }>().answer).toBe(REFUSAL_MESSAGE);

    const emptyRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/ask',
      payload: { question: '   ' },
    });
    expect(emptyRes.statusCode).toBe(400);

    const missingMatch = await app.inject({
      method: 'POST',
      url: '/api/matches/unknown/ask',
      payload: { question: 'Who is the top scorer?' },
    });
    expect(missingMatch.statusCode).toBe(404);
  });

  it('saves grounded ball commentary and broadcasts {"type": "commentary", "seq", "commentary"}', async () => {
    const scorecard = computeScorecard(storedBalls, demoMatch);
    const ball = storedBalls[2]!;
    const commentary = await aiServiceRef.generateBallCommentaryAsync(ball, scorecard);

    expect(commentary).toContain('Virat Kohli');
    expect(commentary).toContain('Mitchell Starc');
    expect(commentary).toContain('SIX');
    expect(savedCommentaries.get(ball.id)).toBe(commentary);

    expect(publishedEvents).toEqual([
      {
        type: 'commentary',
        matchId: 'demo',
        seq: 3,
        commentary,
      },
    ]);
  });

  it('generates innings summary with exactly 3 grounded highlights and broadcasts innings_summary', async () => {
    const scorecard = computeScorecard(storedBalls, demoMatch);
    const summaryResult = await aiServiceRef.generateInningsSummaryAsync(
      'demo',
      1,
      scorecard,
    );

    expect(summaryResult.summary).toContain('India');
    expect(summaryResult.summary).toContain('20/1');
    expect(summaryResult.highlights).toHaveLength(3);
    expect(summaryResult.highlights[0]).toContain('Virat Kohli');
    expect(summaryResult.highlights[0]).toContain('18 runs');

    expect(publishedEvents).toEqual([
      {
        type: 'innings_summary',
        matchId: 'demo',
        innings: 1,
        summary: summaryResult.summary,
        highlights: summaryResult.highlights,
      },
    ]);
  });

  it('triggers commentary and innings_summary non-blockingly from ballService.recordBall', async () => {
    const commentarySpy = vi.fn(
      () => new Promise<string>((resolve) => setTimeout(() => resolve('late'), 250)),
    );
    const summarySpy = vi.fn(async () => ({
      summary: 'Done',
      highlights: ['A', 'B', 'C'] as [string, string, string],
    }));

    const localBalls: Ball[] = storedBalls.slice(0, 5);
    const ballRepo: BallRepository = {
      async listMatches() {
        return [demoMatch];
      },
      async getMatchById(id) {
        return id === 'demo' ? demoMatch : null;
      },
      async updateMatchCycle() {},
      async insertNextBall(matchId: string, input: RecordBallInput): Promise<Ball> {
        const b: Ball = {
          id: 6,
          matchId,
          cycleId: input.cycleId,
          seq: 6,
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
          commentary: null,
          createdAt: new Date(),
        };
        localBalls.push(b);
        return b;
      },
      async getBallsSince() {
        return localBalls;
      },
      async getBallsForCycle() {
        return localBalls;
      },
    };
    const ballCache: BallCache = {
      async append() {},
      async getSince() {
        return null;
      },
    };

    const svc = createBallService(ballRepo, ballCache, {
      aiHooks: {
        onBallCommentary: commentarySpy,
        onInningsSummary: summarySpy,
      },
    });

    const start = Date.now();
    const recorded = await svc.recordBall('demo', {
      cycleId: 1,
      innings: 1,
      overNum: 1,
      legalBallInOver: 6,
      isLegal: true,
      runsBatter: 1,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      striker: 'Rohit Sharma',
      nonStriker: 'Virat Kohli',
      bowler: 'Mitchell Starc',
    });
    const elapsed = Date.now() - start;

    expect(recorded.seq).toBe(6);
    expect(elapsed).toBeLessThan(150); // Must NOT wait for 250ms commentary promise!

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(commentarySpy).toHaveBeenCalledTimes(1);
    expect(summarySpy).toHaveBeenCalledTimes(1);
  });
});
