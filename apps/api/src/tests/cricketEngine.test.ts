import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import type { Ball, Match } from '../db/schema.js';
import {
  createBallService,
  type BallCache,
  type BallRepository,
  type RecordBallInput,
} from '../services/ballService.js';
import {
  computeRunRate,
  computeScorecard,
  formatOvers,
  shouldRotateStrike,
  type BallRecord,
  type MatchMetadata,
} from '../services/cricketEngine.js';
import { createMatchService } from '../services/matchService.js';
import {
  AUSTRALIA_SQUAD,
  INDIA_SQUAD,
  createSimulator,
} from '../services/simulator.js';
import { signAuthToken } from '../utils/auth.js';

function makeBall(overrides: Partial<BallRecord> & Pick<BallRecord, 'seq'>): BallRecord {
  return {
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
    nonStriker: 'Yashasvi Jaiswal',
    bowler: 'Mitchell Starc',
    commentary: null,
    ...overrides,
  };
}

function createInMemoryBallStore(initialMatch: Match): {
  repo: BallRepository;
  cache: BallCache;
  allBalls: Ball[];
  getMatch: () => Match;
} {
  let matchState: Match = { ...initialMatch };
  const allBalls: Ball[] = [];
  let nextId = 1;

  const repo: BallRepository = {
    async listMatches() {
      return [{ ...matchState }];
    },
    async getMatchById(matchId) {
      return matchId === matchState.id ? { ...matchState } : null;
    },
    async updateMatchCycle(matchId, cycleId) {
      if (matchId === matchState.id) {
        matchState = { ...matchState, cycleId, status: 'live' };
      }
    },
    async insertNextBall(matchId: string, input: RecordBallInput): Promise<Ball> {
      const maxSeq = allBalls
        .filter((b) => b.matchId === matchId)
        .reduce((max, b) => Math.max(max, b.seq), 0);

      const ball: Ball = {
        id: nextId++,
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
      allBalls.push(ball);
      return ball;
    },
    async getBallsSince(matchId, sinceSeq) {
      return allBalls
        .filter((b) => b.matchId === matchId && b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);
    },
    async getBallsForCycle(matchId, cycleId) {
      return allBalls
        .filter((b) => b.matchId === matchId && b.cycleId === cycleId)
        .sort((a, b) => a.seq - b.seq);
    },
  };

  const cacheMap = new Map<string, Ball[]>();
  const cache: BallCache = {
    async append(matchId, ball) {
      const list = cacheMap.get(matchId) ?? [];
      list.push(ball);
      if (list.length > 500) {
        list.splice(0, list.length - 500);
      }
      cacheMap.set(matchId, list);
    },
    async getSince(matchId, sinceSeq) {
      const list = cacheMap.get(matchId);
      if (!list || list.length === 0) return null;
      const lowestSeq = list[0]?.seq ?? 1;
      if (sinceSeq < lowestSeq - 1) return null;
      return list.filter((b) => b.seq > sinceSeq).sort((a, b) => a.seq - b.seq);
    },
  };

  return {
    repo,
    cache,
    allBalls,
    getMatch: () => matchState,
  };
}

describe('cricketEngine', () => {
  const baseMatch: MatchMetadata = {
    id: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    oversLimit: 5,
    cycleId: 1,
    status: 'live',
  };

  it('handles 0-ball run rate, overs, strike rate, and economy safely', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(12, 0)).toBe(0);

    const scorecard = computeScorecard([], baseMatch);
    expect(scorecard.totalRuns).toBe(0);
    expect(scorecard.wickets).toBe(0);
    expect(scorecard.legalBalls).toBe(0);
    expect(scorecard.overs).toBe('0.0');
    expect(scorecard.runRate).toBe(0);
    expect(scorecard.currentInnings).toBe(1);
    expect(scorecard.currentOver).toBe(1);
    expect(scorecard.lastSeq).toBe(0);
    expect(Number.isNaN(scorecard.runRate)).toBe(false);
  });

  it('never increments legalBalls or overs on wides and no-balls, and excludes byes/legbyes from bowler runsConceded', () => {
    const sampleBalls: BallRecord[] = [
      makeBall({ seq: 1, legalBallInOver: 1, runsBatter: 4 }),
      makeBall({
        seq: 2,
        legalBallInOver: 1,
        isLegal: false,
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'wide',
      }),
      makeBall({
        seq: 3,
        legalBallInOver: 1,
        isLegal: false,
        runsBatter: 1,
        runsExtras: 1,
        extraType: 'noball',
      }),
      makeBall({
        seq: 4,
        legalBallInOver: 2,
        isLegal: true,
        runsBatter: 0,
        runsExtras: 2,
        extraType: 'bye',
      }),
      makeBall({
        seq: 5,
        legalBallInOver: 3,
        isLegal: true,
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'legbye',
      }),
      makeBall({
        seq: 6,
        legalBallInOver: 4,
        isLegal: true,
        runsBatter: 6,
      }),
      makeBall({
        seq: 7,
        legalBallInOver: 5,
        isLegal: true,
        runsBatter: 0,
        isWicket: true,
        wicketType: 'caught',
      }),
      makeBall({
        seq: 8,
        legalBallInOver: 6,
        isLegal: true,
        striker: 'Virat Kohli',
        runsBatter: 0,
      }),
    ];

    const scorecard = computeScorecard(sampleBalls, baseMatch);
    const inn1 = scorecard.innings[1];

    expect(inn1.legalBalls).toBe(6);
    expect(inn1.overs).toBe('1.0');
    // 4 + 1 (wide) + 2 (noball+1) + 2 (bye) + 1 (legbye) + 6 + 0 + 0 = 16
    expect(inn1.totalRuns).toBe(16);
    expect(inn1.wickets).toBe(1);
    expect(inn1.runRate).toBe(16);

    const rohit = inn1.battingStats.find((b) => b.name === 'Rohit Sharma');
    // Balls faced excludes wide (1), includes noball (1) + 5 legal balls = 6
    expect(rohit?.runs).toBe(11);
    expect(rohit?.balls).toBe(6);
    expect(rohit?.fours).toBe(1);
    expect(rohit?.sixes).toBe(1);
    expect(rohit?.out).toBe(true);
    expect(rohit?.dismissal).toBe('caught');

    const starc = inn1.bowlingStats.find((b) => b.name === 'Mitchell Starc');
    // Conceded excludes bye(2) and legbye(1) => 16 - 3 = 13
    expect(starc?.legalBalls).toBe(6);
    expect(starc?.overs).toBe('1.0');
    expect(starc?.runsConceded).toBe(13);
    expect(starc?.wickets).toBe(1);
    expect(starc?.economy).toBe(13);

    expect(inn1.overTotals).toEqual([
      {
        overNum: 1,
        runs: 16,
        wickets: 1,
        legalBalls: 6,
        complete: true,
      },
    ]);
    expect(inn1.fallOfWickets).toEqual([
      {
        wicketNumber: 1,
        runs: 16,
        overs: '0.5',
        batter: 'Rohit Sharma',
        dismissal: 'caught',
        seq: 7,
      },
    ]);
  });

  it('computes strike rotation accurately for runs, extras, and end of over', () => {
    expect(
      shouldRotateStrike({
        runsBatter: 1,
        runsExtras: 0,
        extraType: 'none',
        isOverComplete: false,
      }),
    ).toBe(true);

    expect(
      shouldRotateStrike({
        runsBatter: 2,
        runsExtras: 0,
        extraType: 'none',
        isOverComplete: false,
      }),
    ).toBe(false);

    expect(
      shouldRotateStrike({
        runsBatter: 1,
        runsExtras: 0,
        extraType: 'none',
        isOverComplete: true,
      }),
    ).toBe(false);

    expect(
      shouldRotateStrike({
        runsBatter: 0,
        runsExtras: 0,
        extraType: 'none',
        isOverComplete: true,
      }),
    ).toBe(true);

    expect(
      shouldRotateStrike({
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'wide',
        isOverComplete: false,
      }),
    ).toBe(false);

    expect(
      shouldRotateStrike({
        runsBatter: 0,
        runsExtras: 1,
        extraType: 'noball',
        isOverComplete: false,
      }),
    ).toBe(false);

    expect(
      shouldRotateStrike({
        runsBatter: 1,
        runsExtras: 1,
        extraType: 'noball',
        isOverComplete: false,
      }),
    ).toBe(true);
  });

  it('filters scorecard strictly by current cycleId', () => {
    const balls: BallRecord[] = [
      makeBall({ seq: 1, cycleId: 1, runsBatter: 6 }),
      makeBall({ seq: 2, cycleId: 1, runsBatter: 4 }),
      makeBall({ seq: 3, cycleId: 2, legalBallInOver: 1, runsBatter: 2 }),
    ];

    const scorecard = computeScorecard(balls, { ...baseMatch, cycleId: 2 });
    expect(scorecard.cycleId).toBe(2);
    expect(scorecard.totalRuns).toBe(2);
    expect(scorecard.legalBalls).toBe(1);
    expect(scorecard.lastSeq).toBe(3);
  });
});

describe('simulator & cycle looping', () => {
  it('uses 11-player squads and loops cycleId while keeping seq strictly increasing', async () => {
    expect(INDIA_SQUAD).toHaveLength(11);
    expect(AUSTRALIA_SQUAD).toHaveLength(11);

    const store = createInMemoryBallStore({
      id: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      oversLimit: 1,
      cycleId: 1,
      status: 'live',
      createdAt: new Date(),
    });

    const ballSvc = createBallService(store.repo, store.cache);
    // Deterministic rng returning 0.3 => always a legal single (1 run).
    const sim = createSimulator({
      ballService: ballSvc,
      rng: () => 0.3,
    });

    // 1 over = 6 legal balls per innings => 12 balls completes cycle 1; ball 13 starts cycle 2.
    for (let i = 0; i < 13; i += 1) {
      await sim.simulateSingleBall('demo');
    }

    expect(store.allBalls).toHaveLength(13);

    // Strictly monotonic seq across entire history including cycle reset.
    for (let i = 0; i < store.allBalls.length; i += 1) {
      expect(store.allBalls[i]?.seq).toBe(i + 1);
    }

    const cycle1Balls = store.allBalls.filter((b) => b.cycleId === 1);
    const cycle2Balls = store.allBalls.filter((b) => b.cycleId === 2);

    expect(cycle1Balls).toHaveLength(12);
    expect(cycle1Balls.slice(0, 6).every((b) => b.innings === 1)).toBe(true);
    expect(cycle1Balls.slice(6, 12).every((b) => b.innings === 2)).toBe(true);
    expect(cycle2Balls).toHaveLength(1);
    expect(cycle2Balls[0]?.innings).toBe(1);
    expect(cycle2Balls[0]?.seq).toBe(13);
    expect(store.getMatch().cycleId).toBe(2);

    // Strike rotated between the two openers on every single ball.
    expect(cycle1Balls[0]?.striker).toBe(INDIA_SQUAD[0]);
    expect(cycle1Balls[1]?.striker).toBe(INDIA_SQUAD[1]);

    // getBallsSince returns every ball after seq=10 ascending.
    const replay = await ballSvc.getBallsSince('demo', 10);
    expect(replay.map((b) => b.seq)).toEqual([11, 12, 13]);
  });
});

describe('match routes', () => {
  let app: FastifyInstance;
  let fanToken: string;
  let adminToken: string;

  beforeAll(async () => {
    const store = createInMemoryBallStore({
      id: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      oversLimit: 5,
      cycleId: 1,
      status: 'live',
      createdAt: new Date(),
    });
    const ballSvc = createBallService(store.repo, store.cache);
    const sim = createSimulator({ ballService: ballSvc, rng: () => 0.3 });
    const matchSvc = createMatchService(ballSvc, sim);

    app = await buildApp({ matchService: matchSvc });
    await app.ready();

    fanToken = signAuthToken({
      sub: 'fan-id',
      role: 'fan',
      email: 'fan@example.com',
      name: 'Fan',
    });
    adminToken = signAuthToken({
      sub: 'admin-id',
      role: 'admin',
      email: 'admin@krikbuzz.live',
      name: 'Admin',
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('enforces admin-only RBAC on POST /api/matches/:id/simulate and returns ordered balls', async () => {
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
    });
    expect(unauth.statusCode).toBe(401);

    const fanRes = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${fanToken}` },
    });
    expect(fanRes.statusCode).toBe(403);

    const sim1 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(sim1.statusCode).toBe(201);
    expect(sim1.json<{ ball: Ball }>().ball.seq).toBe(1);

    const sim2 = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(sim2.statusCode).toBe(201);
    expect(sim2.json<{ ball: Ball }>().ball.seq).toBe(2);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/matches',
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<{ matches: unknown[] }>().matches).toHaveLength(1);

    const detailRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo',
    });
    expect(detailRes.statusCode).toBe(200);
    expect(
      detailRes.json<{ scorecard: { totalRuns: number; legalBalls: number } }>()
        .scorecard.totalRuns,
    ).toBe(2);

    const ballsRes = await app.inject({
      method: 'GET',
      url: '/api/matches/demo/balls?since=1',
    });
    expect(ballsRes.statusCode).toBe(200);
    expect(ballsRes.json<{ balls: Ball[] }>().balls.map((b) => b.seq)).toEqual([
      2,
    ]);

    const missingRes = await app.inject({
      method: 'GET',
      url: '/api/matches/unknown',
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
