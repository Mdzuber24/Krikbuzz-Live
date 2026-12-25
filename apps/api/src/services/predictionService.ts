import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import {
  balls,
  matches,
  predictions,
  users,
  type Ball,
  type Match,
  type Prediction,
} from '../db/schema.js';
import {
  ballService as defaultBallService,
  onBallRecorded,
  type BallService,
} from './ballService.js';
import { computeScorecard } from './cricketEngine.js';
import { isPgUniqueViolation } from '../utils/pgError.js';
import {
  publishRealtimeEvent,
  type RealtimePublisher,
} from './realtimeBus.js';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export const predictionBucketSchema = z.enum(PREDICTION_BUCKETS);

export const predictionBodySchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1),
  bucket: predictionBucketSchema,
});

export type SubmitPredictionBody = z.infer<typeof predictionBodySchema>;

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correctPredictions: number;
}

export class PredictionError extends Error {
  readonly statusCode: 400 | 404 | 409;

  constructor(statusCode: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'PredictionError';
    this.statusCode = statusCode;
  }
}

export function getBucketIndex(bucket: PredictionBucket): 0 | 1 | 2 {
  switch (bucket) {
    case '0-5':
      return 0;
    case '6-10':
      return 1;
    case '11+':
      return 2;
  }
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function computePredictionPoints(
  actualRuns: number,
  predictedBucket: PredictionBucket,
): 10 | 3 | 0 {
  const actualIdx = getBucketIndex(getBucketForRuns(actualRuns));
  const predictedIdx = getBucketIndex(predictedBucket);
  const distance = Math.abs(actualIdx - predictedIdx);

  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

export interface PredictionRepository {
  getMatchById(matchId: string): Promise<Match | null>;
  getCycleBalls(matchId: string, cycleId: number): Promise<Ball[]>;
  hasBallForOver(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
  ): Promise<boolean>;
  insertPrediction(input: {
    matchId: string;
    cycleId: number;
    userId: string;
    innings: number;
    overNum: number;
    bucket: PredictionBucket;
  }): Promise<Prediction>;
  scoreOverPredictions(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
    actualRuns: number,
  ): Promise<number>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
}

export const drizzlePredictionRepository: PredictionRepository = {
  async getMatchById(matchId: string): Promise<Match | null> {
    const [row] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    return row ?? null;
  },

  async getCycleBalls(matchId: string, cycleId: number): Promise<Ball[]> {
    return db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycleId, cycleId)));
  },

  async hasBallForOver(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
  ): Promise<boolean> {
    const [row] = await db
      .select({ id: balls.id })
      .from(balls)
      .where(
        and(
          eq(balls.matchId, matchId),
          eq(balls.cycleId, cycleId),
          eq(balls.innings, innings),
          eq(balls.overNum, overNum),
        ),
      )
      .limit(1);
    return row !== undefined;
  },

  async insertPrediction(input): Promise<Prediction> {
    const [inserted] = await db
      .insert(predictions)
      .values({
        matchId: input.matchId,
        cycleId: input.cycleId,
        userId: input.userId,
        innings: input.innings,
        overNum: input.overNum,
        bucket: input.bucket,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to create prediction');
    }

    return inserted;
  },

  async scoreOverPredictions(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
    actualRuns: number,
  ): Promise<number> {
    return db.transaction(async (tx) => {
      const pending = await tx
        .select()
        .from(predictions)
        .where(
          and(
            eq(predictions.matchId, matchId),
            eq(predictions.cycleId, cycleId),
            eq(predictions.innings, innings),
            eq(predictions.overNum, overNum),
          ),
        );

      for (const pred of pending) {
        const points = computePredictionPoints(actualRuns, pred.bucket);
        await tx
          .update(predictions)
          .set({ pointsAwarded: points })
          .where(eq(predictions.id, pred.id));
      }

      return pending.length;
    });
  },

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const totalPointsSql = sql<number>`COALESCE(SUM(${predictions.pointsAwarded}), 0)::int`;
    const correctCountSql = sql<number>`COUNT(*) FILTER (WHERE ${predictions.pointsAwarded} = 10)::int`;

    const rows = await db
      .select({
        userId: users.id,
        name: users.name,
        points: totalPointsSql,
        correctPredictions: correctCountSql,
      })
      .from(predictions)
      .innerJoin(users, eq(predictions.userId, users.id))
      .where(eq(predictions.matchId, matchId))
      .groupBy(users.id, users.name)
      .orderBy(desc(totalPointsSql), desc(correctCountSql), users.name);

    return rows.map((row, idx) => ({
      rank: idx + 1,
      userId: row.userId,
      name: row.name,
      points: row.points,
      correctPredictions: row.correctPredictions,
    }));
  },
};

export interface PredictionService {
  submitPrediction(input: SubmitPredictionInput): Promise<Prediction>;
  scoreCompletedOver(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
  ): Promise<LeaderboardEntry[]>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
  handleBallRecorded(ball: Ball): Promise<void>;
}

export interface CreatePredictionServiceOptions {
  repo?: PredictionRepository;
  publishEvent?: RealtimePublisher;
}

export function createPredictionService(
  options: CreatePredictionServiceOptions = {},
): PredictionService {
  const repo = options.repo ?? drizzlePredictionRepository;
  const publishEvent = options.publishEvent ?? publishRealtimeEvent;

  async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    return repo.getLeaderboard(matchId);
  }

  async function scoreCompletedOver(
    matchId: string,
    cycleId: number,
    innings: number,
    overNum: number,
  ): Promise<LeaderboardEntry[]> {
    const cycleBalls = await repo.getCycleBalls(matchId, cycleId);
    const overBalls = cycleBalls.filter(
      (b) => b.innings === innings && b.overNum === overNum,
    );

    const actualRuns = overBalls.reduce(
      (sum, ball) => sum + ball.runsBatter + ball.runsExtras,
      0,
    );

    await repo.scoreOverPredictions(
      matchId,
      cycleId,
      innings,
      overNum,
      actualRuns,
    );

    const leaderboard = await repo.getLeaderboard(matchId);
    await publishEvent(matchId, {
      type: 'leaderboard',
      matchId,
      leaderboard,
    });

    return leaderboard;
  }

  async function handleBallRecorded(ball: Ball): Promise<void> {
    const overCompletedByBall = ball.isLegal && ball.legalBallInOver === 6;

    if (overCompletedByBall) {
      await scoreCompletedOver(
        ball.matchId,
        ball.cycleId,
        ball.innings,
        ball.overNum,
      );
      return;
    }

    // Also score when an innings ends mid-over (all out or target chased).
    const match = await repo.getMatchById(ball.matchId);
    if (!match || match.cycleId !== ball.cycleId) {
      return;
    }

    const cycleBalls = await repo.getCycleBalls(ball.matchId, ball.cycleId);
    const scorecard = computeScorecard(cycleBalls, match);
    const inningsScorecard =
      ball.innings === 1 ? scorecard.innings[1] : scorecard.innings[2];

    const allOut = inningsScorecard.wickets >= 10;
    const targetChased =
      ball.innings === 2 &&
      scorecard.target !== null &&
      inningsScorecard.totalRuns >= scorecard.target;

    if (allOut || targetChased) {
      await scoreCompletedOver(
        ball.matchId,
        ball.cycleId,
        ball.innings,
        ball.overNum,
      );
    }
  }

  async function submitPrediction(
    input: SubmitPredictionInput,
  ): Promise<Prediction> {
    const bucketParsed = predictionBucketSchema.safeParse(input.bucket);
    if (!bucketParsed.success) {
      throw new PredictionError(
        400,
        "Bucket must be one of '0-5', '6-10', or '11+'",
      );
    }

    const match = await repo.getMatchById(input.matchId);
    if (!match) {
      throw new PredictionError(404, `Match "${input.matchId}" not found`);
    }

    if (input.over < 1 || input.over > match.oversLimit) {
      throw new PredictionError(
        400,
        `Over must be between 1 and ${match.oversLimit}`,
      );
    }

    const cycleBalls = await repo.getCycleBalls(match.id, match.cycleId);
    const scorecard = computeScorecard(cycleBalls, match);

    if (input.innings < scorecard.currentInnings) {
      throw new PredictionError(409, 'Innings has already completed');
    }

    const alreadyStarted = await repo.hasBallForOver(
      match.id,
      match.cycleId,
      input.innings,
      input.over,
    );
    if (alreadyStarted) {
      throw new PredictionError(409, 'Over has already started');
    }

    try {
      return await repo.insertPrediction({
        matchId: match.id,
        cycleId: match.cycleId,
        userId: input.userId,
        innings: input.innings,
        overNum: input.over,
        bucket: bucketParsed.data,
      });
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        throw new PredictionError(409, 'One prediction per fan per over');
      }
      throw err;
    }
  }

  return {
    submitPrediction,
    scoreCompletedOver,
    getLeaderboard,
    handleBallRecorded,
  };
}

export const predictionService: PredictionService = createPredictionService();

export function attachPredictionScorer(
  service: PredictionService = predictionService,
  _ballSvc: BallService = defaultBallService,
): () => void {
  return onBallRecorded((ball) => service.handleBallRecorded(ball));
}
