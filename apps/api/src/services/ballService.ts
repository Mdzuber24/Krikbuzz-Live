import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { ensureRedisConnected } from '../db/redis.js';
import { balls, matches, type Ball, type Match } from '../db/schema.js';
import {
  generateBallCommentaryAsync,
  generateInningsSummaryAsync,
} from './aiService.js';
import {
  computeScorecard,
  isInningsComplete,
  type ExtraType,
  type MatchScorecard,
} from './cricketEngine.js';

export const REDIS_BALL_CACHE_LIMIT = 500;

export interface RecordBallInput {
  cycleId: number;
  innings: 1 | 2;
  overNum: number;
  legalBallInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  commentary?: string | null;
  createdAt?: Date;
}

export type BallEventListener = (ball: Ball) => void | Promise<void>;

const ballListeners = new Set<BallEventListener>();

export function onBallRecorded(listener: BallEventListener): () => void {
  ballListeners.add(listener);
  return () => {
    ballListeners.delete(listener);
  };
}

export function emitBallRecorded(ball: Ball): void {
  for (const listener of ballListeners) {
    try {
      const result = listener(ball);
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          // Downstream listeners (WS, predictions, AI commentary) isolate their own errors.
        });
      }
    } catch {
      // Never let listener errors break ball persistence.
    }
  }
}

export function getMatchBallsRedisKey(matchId: string): string {
  return `match:${matchId}:balls`;
}

export interface SerializedBall {
  id: number;
  matchId: string;
  cycleId: number;
  seq: number;
  innings: number;
  overNum: number;
  legalBallInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  commentary: string | null;
  createdAt: string;
}

function serializeBall(ball: Ball): SerializedBall {
  return {
    id: ball.id,
    matchId: ball.matchId,
    cycleId: ball.cycleId,
    seq: ball.seq,
    innings: ball.innings,
    overNum: ball.overNum,
    legalBallInOver: ball.legalBallInOver,
    isLegal: ball.isLegal,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    commentary: ball.commentary,
    createdAt: ball.createdAt.toISOString(),
  };
}

function deserializeBall(raw: string): Ball | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedBall>;
    if (
      typeof parsed.id !== 'number' ||
      typeof parsed.matchId !== 'string' ||
      typeof parsed.cycleId !== 'number' ||
      typeof parsed.seq !== 'number' ||
      typeof parsed.innings !== 'number' ||
      typeof parsed.overNum !== 'number' ||
      typeof parsed.legalBallInOver !== 'number' ||
      typeof parsed.isLegal !== 'boolean' ||
      typeof parsed.runsBatter !== 'number' ||
      typeof parsed.runsExtras !== 'number' ||
      typeof parsed.extraType !== 'string' ||
      typeof parsed.isWicket !== 'boolean' ||
      typeof parsed.striker !== 'string' ||
      typeof parsed.nonStriker !== 'string' ||
      typeof parsed.bowler !== 'string' ||
      typeof parsed.createdAt !== 'string'
    ) {
      return null;
    }

    return {
      id: parsed.id,
      matchId: parsed.matchId,
      cycleId: parsed.cycleId,
      seq: parsed.seq,
      innings: parsed.innings,
      overNum: parsed.overNum,
      legalBallInOver: parsed.legalBallInOver,
      isLegal: parsed.isLegal,
      runsBatter: parsed.runsBatter,
      runsExtras: parsed.runsExtras,
      extraType: parsed.extraType,
      isWicket: parsed.isWicket,
      wicketType: parsed.wicketType ?? null,
      striker: parsed.striker,
      nonStriker: parsed.nonStriker,
      bowler: parsed.bowler,
      commentary: parsed.commentary ?? null,
      createdAt: new Date(parsed.createdAt),
    };
  } catch {
    return null;
  }
}

export interface BallRepository {
  listMatches(): Promise<Match[]>;
  getMatchById(matchId: string): Promise<Match | null>;
  updateMatchCycle(matchId: string, cycleId: number): Promise<void>;
  insertNextBall(matchId: string, input: RecordBallInput): Promise<Ball>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]>;
  getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]>;
}

export const drizzleBallRepository: BallRepository = {
  async listMatches(): Promise<Match[]> {
    return db.select().from(matches).orderBy(asc(matches.createdAt));
  },

  async getMatchById(matchId: string): Promise<Match | null> {
    const [row] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    return row ?? null;
  },

  async updateMatchCycle(matchId: string, cycleId: number): Promise<void> {
    await db
      .update(matches)
      .set({ cycleId, status: 'live' })
      .where(eq(matches.id, matchId));
  },

  async insertNextBall(
    matchId: string,
    input: RecordBallInput,
  ): Promise<Ball> {
    return db.transaction(async (tx) => {
      // Lock the match row so concurrent writers always allocate strictly monotonic seq.
      const lockedRows = await tx
        .select({ id: matches.id })
        .from(matches)
        .where(eq(matches.id, matchId))
        .for('update')
        .limit(1);

      if (lockedRows.length === 0) {
        throw new Error(`Match "${matchId}" not found`);
      }

      const [maxRow] = await tx
        .select({
          maxSeq: sql<number>`COALESCE(MAX(${balls.seq}), 0)::int`,
        })
        .from(balls)
        .where(eq(balls.matchId, matchId));

      const nextSeq = (maxRow?.maxSeq ?? 0) + 1;

      const [inserted] = await tx
        .insert(balls)
        .values({
          matchId,
          cycleId: input.cycleId,
          seq: nextSeq,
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
          // Stamp from Node.js to avoid remote Postgres-vs-app clock skew.
          createdAt: input.createdAt ?? new Date(),
        })
        .returning();

      if (!inserted) {
        throw new Error(`Failed to insert ball for match "${matchId}"`);
      }

      return inserted;
    });
  },

  async getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]> {
    return db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), gt(balls.seq, sinceSeq)))
      .orderBy(asc(balls.seq));
  },

  async getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]> {
    return db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycleId, cycleId)))
      .orderBy(asc(balls.seq));
  },
};

export interface BallCache {
  append(matchId: string, ball: Ball): Promise<void>;
  getSince(matchId: string, sinceSeq: number): Promise<Ball[] | null>;
}

export const redisBallCache: BallCache = {
  async append(matchId: string, ball: Ball): Promise<void> {
    const redis = await ensureRedisConnected();
    if (!redis) return;

    try {
      const key = getMatchBallsRedisKey(matchId);
      const member = JSON.stringify(serializeBall(ball));
      const pipeline = redis.pipeline();
      pipeline.zadd(key, ball.seq, member);
      pipeline.zremrangebyrank(key, 0, -(REDIS_BALL_CACHE_LIMIT + 1));
      await pipeline.exec();
    } catch {
      // Cache write errors must not disrupt persistence.
    }
  },

  async getSince(matchId: string, sinceSeq: number): Promise<Ball[] | null> {
    const redis = await ensureRedisConnected();
    if (!redis) return null;

    try {
      const key = getMatchBallsRedisKey(matchId);
      const lowest = await redis.zrange(key, 0, 0, 'WITHSCORES');
      if (lowest.length < 2) return null;

      const lowestSeq = Number(lowest[1]);
      if (!Number.isFinite(lowestSeq)) return null;

      // Fall back to Postgres if Redis trimmed away balls newer than sinceSeq.
      if (sinceSeq < lowestSeq - 1) {
        return null;
      }

      const rawMembers = await redis.zrangebyscore(
        key,
        `(${sinceSeq}`,
        '+inf',
      );
      const parsed: Ball[] = [];
      for (const raw of rawMembers) {
        const ball = deserializeBall(raw);
        if (!ball) {
          return null;
        }
        parsed.push(ball);
      }

      parsed.sort((a, b) => a.seq - b.seq);
      return parsed;
    } catch {
      return null;
    }
  },
};

export interface BallService {
  recordBall(matchId: string, input: RecordBallInput): Promise<Ball>;
  getBallsSince(matchId: string, sinceSeq?: number): Promise<Ball[]>;
  getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]>;
  listMatches(): Promise<Match[]>;
  getMatchById(matchId: string): Promise<Match | null>;
  getMatchCached?(matchId: string): Promise<Match | null>;
  getScorecardSnapshot?(matchId: string): Promise<MatchScorecard | null>;
  applyExternalBall?(ball: Ball, scorecard?: MatchScorecard): void;
  updateMatchCycle(matchId: string, cycleId: number): Promise<void>;
}

interface CachedMatchState {
  match: Match;
  /** Ring buffer of recent balls ordered ascending by seq (capped at REDIS_BALL_CACHE_LIMIT). */
  ringBuffer: Ball[];
  /** Balls belonging to the current cycleId for fast scorecard computation. */
  cycleBalls: Ball[];
  scorecard: MatchScorecard;
}

export interface BallAiHooks {
  onBallCommentary(ball: Ball, scorecard: MatchScorecard): Promise<unknown>;
  onInningsSummary(
    matchId: string,
    innings: 1 | 2,
    scorecard: MatchScorecard,
  ): Promise<unknown>;
}

export interface CreateBallServiceOptions {
  aiHooks?: BallAiHooks | null;
}

const defaultAiHooks: BallAiHooks = {
  onBallCommentary: generateBallCommentaryAsync,
  onInningsSummary: generateInningsSummaryAsync,
};

export function createBallService(
  repo: BallRepository = drizzleBallRepository,
  cache: BallCache = redisBallCache,
  options: CreateBallServiceOptions = {},
): BallService {
  const aiHooks =
    options.aiHooks !== undefined
      ? options.aiHooks
      : process.env.NODE_ENV === 'test'
        ? null
        : defaultAiHooks;

  const memoryCache = new Map<string, CachedMatchState>();
  const inFlightHydrations = new Map<string, Promise<CachedMatchState | null>>();

  function upsertBallIntoState(
    state: CachedMatchState,
    ball: Ball,
    precomputedScorecard?: MatchScorecard,
  ): void {
    const existingIdx = state.ringBuffer.findIndex((b) => b.seq === ball.seq);
    if (existingIdx >= 0) {
      state.ringBuffer[existingIdx] = ball;
    } else {
      const last = state.ringBuffer[state.ringBuffer.length - 1];
      if (!last || ball.seq > last.seq) {
        state.ringBuffer.push(ball);
      } else {
        state.ringBuffer.push(ball);
        state.ringBuffer.sort((a, b) => a.seq - b.seq);
      }
      if (state.ringBuffer.length > REDIS_BALL_CACHE_LIMIT) {
        state.ringBuffer.splice(0, state.ringBuffer.length - REDIS_BALL_CACHE_LIMIT);
      }
    }

    if (ball.cycleId > state.match.cycleId) {
      state.match = { ...state.match, cycleId: ball.cycleId };
      state.cycleBalls = [ball];
    } else if (ball.cycleId === state.match.cycleId) {
      const cIdx = state.cycleBalls.findIndex((b) => b.seq === ball.seq);
      if (cIdx >= 0) {
        state.cycleBalls[cIdx] = ball;
      } else {
        const lastC = state.cycleBalls[state.cycleBalls.length - 1];
        if (!lastC || ball.seq > lastC.seq) {
          state.cycleBalls.push(ball);
        } else {
          state.cycleBalls.push(ball);
          state.cycleBalls.sort((a, b) => a.seq - b.seq);
        }
      }
    }

    state.scorecard =
      precomputedScorecard ?? computeScorecard(state.cycleBalls, state.match);
  }

  async function hydrateMatchState(
    matchId: string,
  ): Promise<CachedMatchState | null> {
    const existing = memoryCache.get(matchId);
    if (existing) {
      return existing;
    }

    const inFlight = inFlightHydrations.get(matchId);
    if (inFlight) {
      return inFlight;
    }

    // Deduplicate concurrent cold connects into ONE DB hydration per matchId.
    const promise = (async (): Promise<CachedMatchState | null> => {
      try {
        const match = await repo.getMatchById(matchId);
        if (!match) return null;

        const [allRecent, cycleBalls] = await Promise.all([
          repo.getBallsSince(matchId, 0),
          repo.getBallsForCycle(matchId, match.cycleId),
        ]);

        const sortedRecent = allRecent
          .slice()
          .sort((a, b) => a.seq - b.seq)
          .slice(-REDIS_BALL_CACHE_LIMIT);
        const sortedCycle = cycleBalls.slice().sort((a, b) => a.seq - b.seq);

        const state: CachedMatchState = {
          match,
          ringBuffer: sortedRecent,
          cycleBalls: sortedCycle,
          scorecard: computeScorecard(sortedCycle, match),
        };
        memoryCache.set(matchId, state);
        return state;
      } finally {
        inFlightHydrations.delete(matchId);
      }
    })();

    inFlightHydrations.set(matchId, promise);
    return promise;
  }

  async function triggerAiAfterBall(
    ball: Ball,
    precomputedScorecard?: MatchScorecard,
  ): Promise<void> {
    if (!aiHooks) return;

    const state = await hydrateMatchState(ball.matchId);
    if (!state) return;

    const scorecard = precomputedScorecard ?? state.scorecard;

    // Fire-and-forget commentary AFTER the ball is saved & broadcast.
    void aiHooks.onBallCommentary(ball, scorecard).catch(() => {
      // Never propagate commentary errors.
    });

    const inningsNum: 1 | 2 = ball.innings === 2 ? 2 : 1;
    const innScorecard = scorecard.innings[inningsNum];
    const inningsEnded =
      isInningsComplete(innScorecard, state.match.oversLimit) ||
      (inningsNum === 2 &&
        scorecard.target !== null &&
        innScorecard.totalRuns >= scorecard.target);

    if (inningsEnded) {
      void aiHooks
        .onInningsSummary(ball.matchId, inningsNum, scorecard)
        .catch(() => {
          // Never propagate summary errors.
        });
    }
  }

  return {
    async recordBall(matchId: string, input: RecordBallInput): Promise<Ball> {
      const nodeCreatedAt = input.createdAt ?? new Date();
      const inserted = await repo.insertNextBall(matchId, {
        ...input,
        createdAt: nodeCreatedAt,
      });

      // Update in-memory ring buffer & scorecard immediately before local fan-out.
      const existingState = memoryCache.get(matchId);
      let nextScorecard: MatchScorecard | undefined;
      if (existingState) {
        upsertBallIntoState(existingState, inserted);
        nextScorecard = existingState.scorecard;
      } else {
        const hydrated = await hydrateMatchState(matchId);
        if (hydrated) {
          upsertBallIntoState(hydrated, inserted);
          nextScorecard = hydrated.scorecard;
        }
      }

      // Emit synchronously so local WS sockets get 0ms fan-out.
      emitBallRecorded(inserted);

      // Persist to Redis ring buffer asynchronously (never blocks WS fan-out).
      void cache.append(matchId, inserted).catch(() => {});

      // Fire-and-forget AI commentary & innings summary.
      void triggerAiAfterBall(inserted, nextScorecard).catch(() => {});
      return inserted;
    },

    async getBallsSince(matchId: string, sinceSeq = 0): Promise<Ball[]> {
      const safeSince = Math.max(0, Math.floor(sinceSeq));
      const state = await hydrateMatchState(matchId);

      if (state) {
        if (state.ringBuffer.length === 0) {
          return [];
        }
        const lowestCachedSeq = state.ringBuffer[0]?.seq ?? 1;
        if (safeSince >= lowestCachedSeq - 1) {
          return state.ringBuffer.filter((b) => b.seq > safeSince);
        }
      }

      const cached = await cache.getSince(matchId, safeSince);
      if (cached !== null) {
        return cached;
      }
      return repo.getBallsSince(matchId, safeSince);
    },

    async getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]> {
      const state = memoryCache.get(matchId);
      if (state && state.match.cycleId === cycleId) {
        return state.cycleBalls.slice();
      }
      return repo.getBallsForCycle(matchId, cycleId);
    },

    async listMatches(): Promise<Match[]> {
      return repo.listMatches();
    },

    async getMatchById(matchId: string): Promise<Match | null> {
      return repo.getMatchById(matchId);
    },

    async getMatchCached(matchId: string): Promise<Match | null> {
      const state = await hydrateMatchState(matchId);
      return state ? { ...state.match } : null;
    },

    async getScorecardSnapshot(matchId: string): Promise<MatchScorecard | null> {
      const state = await hydrateMatchState(matchId);
      return state ? state.scorecard : null;
    },

    applyExternalBall(ball: Ball, scorecard?: MatchScorecard): void {
      const state = memoryCache.get(ball.matchId);
      if (!state) return;
      upsertBallIntoState(state, ball, scorecard);
    },

    async updateMatchCycle(matchId: string, cycleId: number): Promise<void> {
      await repo.updateMatchCycle(matchId, cycleId);
      const state = memoryCache.get(matchId);
      if (state) {
        state.match = { ...state.match, cycleId, status: 'live' };
        state.cycleBalls = [];
        state.scorecard = computeScorecard([], state.match);
      }
    },
  };
}

export const ballService: BallService = createBallService();
