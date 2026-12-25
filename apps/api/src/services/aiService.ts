import { createHash } from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../config/env.js';
import { db } from '../db/index.js';
import { ensureRedisConnected } from '../db/redis.js';
import { balls, matches, type Ball, type Match } from '../db/schema.js';
import {
  computeScorecard,
  type ExtraType,
  type InningsScorecard,
  type MatchScorecard,
} from './cricketEngine.js';
import {
  publishRealtimeEvent,
  type RealtimePublisher,
} from './realtimeBus.js';

export const COMMENTARY_MODEL = 'gemini-2.5-flash-lite';
export const SUMMARY_MODEL = 'gemini-2.5-flash-lite';
export const ASK_MODEL = 'gemini-2.5-flash';

export const COMMENTARY_TIMEOUT_MS = 6000;
export const SUMMARY_TIMEOUT_MS = 8000;
export const ASK_TIMEOUT_MS = 10_000;
export const ASK_CACHE_TTL_SECONDS = 60;

export const REFUSAL_MESSAGE =
  'I cannot answer that from the current match data.';

export const COMMENTARY_SYSTEM_PROMPT =
  'Write exactly ONE lively cricket commentary sentence strictly from the JSON provided. Never invent shot types, fielding positions, ball speeds, stadium details, or crowd reactions.';

export const ASK_SYSTEM_PROMPT =
  "You are Krikbuzz Match Analyst. Answer the user's question using ONLY the exact numbers and facts present in the MATCH_SNAPSHOT JSON below. Do not calculate estimates, invent stats, or use outside cricket knowledge. If the answer cannot be directly verified from MATCH_SNAPSHOT (for example: weather, pitch conditions, player career stats, future match winner, or events not in the data), reply strictly with: 'I cannot answer that from the current match data.'";

export const askBodySchema = z.object({
  question: z.string().trim().min(1).max(400),
});

const inningsSummarySchema = z.object({
  summary: z.string().trim().min(1),
  highlights: z.tuple([
    z.string().trim().min(1),
    z.string().trim().min(1),
    z.string().trim().min(1),
  ]),
});

export interface InningsSummaryResult {
  summary: string;
  highlights: [string, string, string];
}

export interface BallCommentaryPayload {
  striker: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
  overNum: number;
  legalBallInOver: number;
  totalRuns: number;
  wickets: number;
}

export interface MatchTruthSnapshot {
  match: {
    id: string;
    teamA: string;
    teamB: string;
    status: Match['status'];
    oversLimit: number;
    cycleId: number;
    currentInnings: 1 | 2;
    currentOver: number;
    target: number | null;
    requiredRuns: number | null;
    result: string | null;
  };
  innings: {
    1: InningsScorecard;
    2: InningsScorecard;
  };
  topScorer: {
    name: string;
    runs: number;
    balls: number;
    fours: number;
    sixes: number;
    innings: 1 | 2;
    team: string;
  } | null;
  highestWicketTaker: {
    name: string;
    wickets: number;
    runsConceded: number;
    overs: string;
    innings: 1 | 2;
    team: string;
  } | null;
  last6Balls: Array<{
    seq: number;
    innings: number;
    overNum: number;
    legalBallInOver: number;
    isLegal: boolean;
    striker: string;
    nonStriker: string;
    bowler: string;
    runsBatter: number;
    runsExtras: number;
    extraType: ExtraType;
    isWicket: boolean;
    wicketType: string | null;
  }>;
  latestSeq: number;
}

export class AiMatchNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(matchId: string) {
    super(`Match "${matchId}" not found`);
    this.name = 'AiMatchNotFoundError';
  }
}

export function buildAskCacheKey(
  matchId: string,
  latestSeq: number,
  question: string,
): string {
  const normalized = question.trim().toLowerCase().replace(/\s+/g, ' ');
  const hash = createHash('sha256')
    .update(normalized)
    .digest('hex')
    .slice(0, 16);
  return `ask:${matchId}:${latestSeq}:${hash}`;
}

export function buildBallCommentaryPayload(
  ball: Ball,
  scorecard: MatchScorecard,
): BallCommentaryPayload {
  const activeInnings =
    ball.innings === 1 ? scorecard.innings[1] : scorecard.innings[2];

  return {
    striker: ball.striker,
    bowler: ball.bowler,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    overNum: ball.overNum,
    legalBallInOver: ball.legalBallInOver,
    totalRuns: activeInnings.totalRuns,
    wickets: activeInnings.wickets,
  };
}

export function buildFallbackCommentary(
  payload: BallCommentaryPayload,
): string {
  const overLabel = `${Math.max(0, payload.overNum - 1)}.${payload.legalBallInOver}`;

  if (payload.isWicket) {
    return `${overLabel}: WICKET! ${payload.bowler} removes ${payload.striker} (${payload.wicketType ?? 'out'}), and the score stands at ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.extraType === 'wide') {
    return `${overLabel}: ${payload.bowler} bowls a wide to ${payload.striker} for ${payload.runsExtras} extra${payload.runsExtras === 1 ? '' : 's'}, moving the score to ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.extraType === 'noball') {
    return `${overLabel}: No-ball from ${payload.bowler} to ${payload.striker} with ${payload.runsBatter} off the bat and ${payload.runsExtras} extra, score now ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.extraType === 'bye' || payload.extraType === 'legbye') {
    return `${overLabel}: ${payload.bowler} to ${payload.striker}, ${payload.runsExtras} ${payload.extraType}${payload.runsExtras === 1 ? '' : 's'} added to reach ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.runsBatter === 6) {
    return `${overLabel}: SIX! ${payload.striker} takes ${payload.bowler} for 6 runs to lift the score to ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.runsBatter === 4) {
    return `${overLabel}: FOUR! ${payload.striker} scores 4 runs off ${payload.bowler}, moving to ${payload.totalRuns}/${payload.wickets}.`;
  }
  if (payload.runsBatter === 0) {
    return `${overLabel}: Dot ball from ${payload.bowler} to ${payload.striker}, keeping the score at ${payload.totalRuns}/${payload.wickets}.`;
  }
  return `${overLabel}: ${payload.striker} scores ${payload.runsBatter} run${payload.runsBatter === 1 ? '' : 's'} off ${payload.bowler} to make it ${payload.totalRuns}/${payload.wickets}.`;
}

export function buildFallbackInningsSummary(
  inningsScorecard: InningsScorecard,
): InningsSummaryResult {
  const topBatter = inningsScorecard.battingStats
    .slice()
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];

  const topBowler = inningsScorecard.bowlingStats
    .slice()
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];

  const bestOver = inningsScorecard.overTotals
    .slice()
    .sort((a, b) => b.runs - a.runs || a.overNum - b.overNum)[0];

  const summary = `${inningsScorecard.battingTeam} posted ${inningsScorecard.totalRuns}/${inningsScorecard.wickets} in ${inningsScorecard.overs} overs (run rate ${inningsScorecard.runRate}) against ${inningsScorecard.bowlingTeam}.`;

  const h1 = topBatter
    ? `Top scorer: ${topBatter.name} with ${topBatter.runs} runs off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
    : `${inningsScorecard.battingTeam} scored ${inningsScorecard.totalRuns} runs with ${inningsScorecard.wickets} wickets lost.`;

  const h2 = topBowler
    ? `Bowling leader: ${topBowler.name} returned ${topBowler.wickets}/${topBowler.runsConceded} in ${topBowler.overs} overs (economy ${topBowler.economy}).`
    : `${inningsScorecard.bowlingTeam} bowled ${inningsScorecard.overs} overs at a run rate of ${inningsScorecard.runRate}.`;

  const h3 = bestOver
    ? `Highest-scoring over: Over ${bestOver.overNum} yielded ${bestOver.runs} runs and ${bestOver.wickets} wicket${bestOver.wickets === 1 ? '' : 's'}.`
    : `Fall of wickets: ${inningsScorecard.fallOfWickets.length} wicket${inningsScorecard.fallOfWickets.length === 1 ? '' : 's'} fell in innings ${inningsScorecard.innings}.`;

  return {
    summary,
    highlights: [h1, h2, h3],
  };
}

export function buildMatchTruthSnapshot(
  match: Match,
  cycleBalls: readonly Ball[],
  scorecard: MatchScorecard,
): MatchTruthSnapshot {
  const sortedBalls = cycleBalls.slice().sort((a, b) => a.seq - b.seq);

  let topScorer: MatchTruthSnapshot['topScorer'] = null;
  let highestWicketTaker: MatchTruthSnapshot['highestWicketTaker'] = null;

  for (const inningsNum of [1, 2] as const) {
    const inn = scorecard.innings[inningsNum];
    for (const batter of inn.battingStats) {
      if (
        !topScorer ||
        batter.runs > topScorer.runs ||
        (batter.runs === topScorer.runs && batter.balls < topScorer.balls)
      ) {
        topScorer = {
          name: batter.name,
          runs: batter.runs,
          balls: batter.balls,
          fours: batter.fours,
          sixes: batter.sixes,
          innings: inningsNum,
          team: inn.battingTeam,
        };
      }
    }

    for (const bowler of inn.bowlingStats) {
      if (
        !highestWicketTaker ||
        bowler.wickets > highestWicketTaker.wickets ||
        (bowler.wickets === highestWicketTaker.wickets &&
          bowler.runsConceded < highestWicketTaker.runsConceded)
      ) {
        highestWicketTaker = {
          name: bowler.name,
          wickets: bowler.wickets,
          runsConceded: bowler.runsConceded,
          overs: bowler.overs,
          innings: inningsNum,
          team: inn.bowlingTeam,
        };
      }
    }
  }

  const last6Balls = sortedBalls.slice(-6).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    overNum: b.overNum,
    legalBallInOver: b.legalBallInOver,
    isLegal: b.isLegal,
    striker: b.striker,
    nonStriker: b.nonStriker,
    bowler: b.bowler,
    runsBatter: b.runsBatter,
    runsExtras: b.runsExtras,
    extraType: b.extraType,
    isWicket: b.isWicket,
    wicketType: b.wicketType,
  }));

  return {
    match: {
      id: match.id,
      teamA: match.teamA,
      teamB: match.teamB,
      status: match.status,
      oversLimit: match.oversLimit,
      cycleId: match.cycleId,
      currentInnings: scorecard.currentInnings,
      currentOver: scorecard.currentOver,
      target: scorecard.target,
      requiredRuns: scorecard.requiredRuns,
      result: scorecard.result,
    },
    innings: {
      1: scorecard.innings[1],
      2: scorecard.innings[2],
    },
    topScorer,
    highestWicketTaker,
    last6Balls,
    latestSeq: scorecard.lastSeq,
  };
}

const OUT_OF_SCOPE_PATTERN =
  /\b(weather|rain|temperature|humidity|wind|forecast|stadium|venue|crowd|pitch|career|salary|net\s+worth|age|birthday|spouse|who\s+will\s+win|predict|future|next\s+ball|umpire|toss|injury|injured|ranking|history|world\s+cup)\b/i;

export function answerFromSnapshotFallback(
  snapshot: MatchTruthSnapshot,
  question: string,
): string {
  const q = question.trim().toLowerCase();
  if (!q || OUT_OF_SCOPE_PATTERN.test(q)) {
    return REFUSAL_MESSAGE;
  }

  if (/\b(top\s+scorer|highest\s+scorer|most\s+runs|leading\s+scorer)\b/i.test(q)) {
    if (!snapshot.topScorer) {
      return REFUSAL_MESSAGE;
    }
    const s = snapshot.topScorer;
    return `${s.name} (${s.team}) is the top scorer with ${s.runs} runs off ${s.balls} balls (${s.fours} fours, ${s.sixes} sixes) in innings ${s.innings}.`;
  }

  if (
    /\b(highest\s+wicket|most\s+wickets|top\s+bowler|leading\s+wicket)\b/i.test(q)
  ) {
    if (!snapshot.highestWicketTaker || snapshot.highestWicketTaker.wickets === 0) {
      return snapshot.highestWicketTaker
        ? `No wickets have been taken yet; ${snapshot.highestWicketTaker.name} has 0/${snapshot.highestWicketTaker.runsConceded} in ${snapshot.highestWicketTaker.overs} overs.`
        : REFUSAL_MESSAGE;
    }
    const b = snapshot.highestWicketTaker;
    return `${b.name} (${b.team}) is the highest wicket-taker with ${b.wickets} wicket${b.wickets === 1 ? '' : 's'} for ${b.runsConceded} runs in ${b.overs} overs.`;
  }

  if (/\b(target|required)\b/i.test(q)) {
    if (snapshot.match.target === null) {
      return REFUSAL_MESSAGE;
    }
    return `The target is ${snapshot.match.target} runs, and ${snapshot.match.requiredRuns ?? 0} runs are required.`;
  }

  if (/\b(score|total\s+runs|run\s+rate|how\s+many\s+runs|how\s+many\s+wickets|overs)\b/i.test(q)) {
    const active = snapshot.innings[snapshot.match.currentInnings];
    return `${active.battingTeam} are ${active.totalRuns}/${active.wickets} in ${active.overs} overs (run rate ${active.runRate}) in innings ${active.innings}.`;
  }

  if (/\b(last\s+ball|last\s+6|recent)\b/i.test(q)) {
    const last = snapshot.last6Balls[snapshot.last6Balls.length - 1];
    if (!last) {
      return REFUSAL_MESSAGE;
    }
    return `Last ball (seq ${last.seq}, ${last.overNum}.${last.legalBallInOver}): ${last.bowler} to ${last.striker}, ${last.runsBatter} batter runs, ${last.runsExtras} extras (${last.extraType})${last.isWicket ? `, WICKET (${last.wicketType ?? 'out'})` : ''}.`;
  }

  return REFUSAL_MESSAGE;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`AI call timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export interface AiRepository {
  getMatchById(matchId: string): Promise<Match | null>;
  getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]>;
  saveBallCommentary(ballId: number, commentary: string): Promise<void>;
}

export const drizzleAiRepository: AiRepository = {
  async getMatchById(matchId: string): Promise<Match | null> {
    const [row] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);
    return row ?? null;
  },

  async getBallsForCycle(matchId: string, cycleId: number): Promise<Ball[]> {
    return db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), eq(balls.cycleId, cycleId)))
      .orderBy(asc(balls.seq));
  },

  async saveBallCommentary(ballId: number, commentary: string): Promise<void> {
    await db
      .update(balls)
      .set({ commentary })
      .where(eq(balls.id, ballId));
  },
};

export interface AiCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export const redisAiCache: AiCache = {
  async get(key: string): Promise<string | null> {
    const redis = await ensureRedisConnected();
    if (!redis) return null;
    try {
      return await redis.get(key);
    } catch {
      return null;
    }
  },

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const redis = await ensureRedisConnected();
    if (!redis) return;
    try {
      await redis.set(key, value, 'EX', ttlSeconds);
    } catch {
      // Cache failures must never block answers.
    }
  },
};

export interface AiGenerator {
  generateCommentary(payload: BallCommentaryPayload): Promise<string | null>;
  generateInningsSummary(
    inningsScorecard: InningsScorecard,
    target: number | null,
  ): Promise<InningsSummaryResult | null>;
  answerQuestion(
    snapshot: MatchTruthSnapshot,
    question: string,
  ): Promise<string | null>;
}

function createGeminiGenerator(apiKey: string): AiGenerator {
  let client: GoogleGenAI | null = null;

  const getClient = (): GoogleGenAI | null => {
    if (!apiKey) return null;
    if (!client) {
      client = new GoogleGenAI({ apiKey });
    }
    return client;
  };

  return {
    async generateCommentary(
      payload: BallCommentaryPayload,
    ): Promise<string | null> {
      const ai = getClient();
      if (!ai) return null;

      const response = await withTimeout(
        ai.models.generateContent({
          model: COMMENTARY_MODEL,
          contents: JSON.stringify(payload),
          config: {
            systemInstruction: COMMENTARY_SYSTEM_PROMPT,
            temperature: 0.3,
          },
        }),
        COMMENTARY_TIMEOUT_MS,
      );

      const text = response.text?.trim();
      if (!text) return null;
      return text.split(/\r?\n/)[0]?.trim() || null;
    },

    async generateInningsSummary(
      inningsScorecard: InningsScorecard,
      target: number | null,
    ): Promise<InningsSummaryResult | null> {
      const ai = getClient();
      if (!ai) return null;

      const response = await withTimeout(
        ai.models.generateContent({
          model: SUMMARY_MODEL,
          contents: JSON.stringify({ ...inningsScorecard, target }),
          config: {
            systemInstruction:
              'Summarize this completed cricket innings strictly using the JSON provided. Return a concise summary and exactly 3 factual highlights. Never invent facts outside the JSON.',
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                highlights: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  minItems: '3',
                  maxItems: '3',
                },
              },
              required: ['summary', 'highlights'],
            },
          },
        }),
        SUMMARY_TIMEOUT_MS,
      );

      const raw = response.text;
      if (!raw) return null;

      const parsed = inningsSummarySchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    },

    async answerQuestion(
      snapshot: MatchTruthSnapshot,
      question: string,
    ): Promise<string | null> {
      const ai = getClient();
      if (!ai) return null;

      const response = await withTimeout(
        ai.models.generateContent({
          model: ASK_MODEL,
          contents: [
            ASK_SYSTEM_PROMPT,
            '',
            'MATCH_SNAPSHOT:',
            JSON.stringify(snapshot),
            '',
            `QUESTION: ${question}`,
          ].join('\n'),
          config: {
            temperature: 0,
          },
        }),
        ASK_TIMEOUT_MS,
      );

      const answer = response.text?.trim();
      return answer || null;
    },
  };
}

export interface AiService {
  generateBallCommentaryAsync(
    ball: Ball,
    scorecard: MatchScorecard,
  ): Promise<string>;
  generateInningsSummaryAsync(
    matchId: string,
    innings: 1 | 2,
    scorecard: MatchScorecard,
  ): Promise<InningsSummaryResult>;
  askMatch(matchId: string, question: string): Promise<string>;
}

export interface CreateAiServiceOptions {
  repo?: AiRepository;
  cache?: AiCache;
  generator?: AiGenerator;
  publishEvent?: RealtimePublisher;
  apiKey?: string;
}

export function createAiService(
  options: CreateAiServiceOptions = {},
): AiService {
  const repo = options.repo ?? drizzleAiRepository;
  const cache = options.cache ?? redisAiCache;
  const generator =
    options.generator ?? createGeminiGenerator(options.apiKey ?? env.GEMINI_API_KEY);
  const publishEvent = options.publishEvent ?? publishRealtimeEvent;

  async function generateBallCommentaryAsync(
    ball: Ball,
    scorecard: MatchScorecard,
  ): Promise<string> {
    const payload = buildBallCommentaryPayload(ball, scorecard);
    let commentary: string | null = null;

    try {
      commentary = await generator.generateCommentary(payload);
    } catch {
      commentary = null;
    }

    const finalText = commentary || buildFallbackCommentary(payload);

    try {
      await repo.saveBallCommentary(ball.id, finalText);
    } catch {
      // Do not fail live broadcast if commentary update fails.
    }

    try {
      await publishEvent(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary: finalText,
      });
    } catch {
      // Isolate broadcast failures from fire-and-forget commentary.
    }

    return finalText;
  }

  async function generateInningsSummaryAsync(
    matchId: string,
    innings: 1 | 2,
    scorecard: MatchScorecard,
  ): Promise<InningsSummaryResult> {
    const inningsScorecard = scorecard.innings[innings];
    let result: InningsSummaryResult | null = null;

    try {
      result = await generator.generateInningsSummary(
        inningsScorecard,
        scorecard.target,
      );
    } catch {
      result = null;
    }

    const finalResult = result ?? buildFallbackInningsSummary(inningsScorecard);

    try {
      await publishEvent(matchId, {
        type: 'innings_summary',
        matchId,
        innings,
        summary: finalResult.summary,
        highlights: finalResult.highlights,
      });
    } catch {
      // Isolate broadcast failures.
    }

    return finalResult;
  }

  async function askMatch(matchId: string, question: string): Promise<string> {
    const match = await repo.getMatchById(matchId);
    if (!match) {
      throw new AiMatchNotFoundError(matchId);
    }

    const cycleBalls = await repo.getBallsForCycle(match.id, match.cycleId);
    const scorecard = computeScorecard(cycleBalls, match);
    const snapshot = buildMatchTruthSnapshot(match, cycleBalls, scorecard);

    const cacheKey = buildAskCacheKey(match.id, snapshot.latestSeq, question);
    const cached = await cache.get(cacheKey);
    if (cached !== null) {
      return cached;
    }

    let answer: string | null = null;
    try {
      answer = await generator.answerQuestion(snapshot, question);
    } catch {
      answer = null;
    }

    const finalAnswer = answer ?? answerFromSnapshotFallback(snapshot, question);
    await cache.set(cacheKey, finalAnswer, ASK_CACHE_TTL_SECONDS);
    return finalAnswer;
  }

  return {
    generateBallCommentaryAsync,
    generateInningsSummaryAsync,
    askMatch,
  };
}

export const aiService: AiService = createAiService();

export function generateBallCommentaryAsync(
  ball: Ball,
  scorecard: MatchScorecard,
): Promise<string> {
  return aiService.generateBallCommentaryAsync(ball, scorecard);
}

export function generateInningsSummaryAsync(
  matchId: string,
  innings: 1 | 2,
  scorecard: MatchScorecard,
): Promise<InningsSummaryResult> {
  return aiService.generateInningsSummaryAsync(matchId, innings, scorecard);
}
