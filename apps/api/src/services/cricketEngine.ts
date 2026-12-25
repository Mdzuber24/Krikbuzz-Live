export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';
export type MatchStatus = 'live' | 'completed';

export interface MatchMetadata {
  id: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  cycleId: number;
  status: MatchStatus;
}

export interface BallRecord {
  id?: number;
  matchId?: string;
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
  createdAt?: Date | string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface OverTotal {
  overNum: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
}

export interface FallOfWicket {
  wicketNumber: number;
  runs: number;
  overs: string;
  batter: string;
  dismissal: string;
  seq: number;
}

export interface InningsScorecard {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  battingStats: BatterStats[];
  bowlingStats: BowlerStats[];
  overTotals: OverTotal[];
  fallOfWickets: FallOfWicket[];
}

export interface MatchScorecard {
  matchId: string;
  cycleId: number;
  teamA: string;
  teamB: string;
  oversLimit: number;
  status: MatchStatus;
  currentInnings: 1 | 2;
  currentOver: number;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  requiredRuns: number | null;
  result: string | null;
  innings: {
    1: InningsScorecard;
    2: InningsScorecard;
  };
  currentBatters: {
    striker: string | null;
    nonStriker: string | null;
  };
  currentBowler: string | null;
  lastSeq: number;
  lastBall: BallRecord | null;
}

export interface MatchScorecardSummary {
  cycleId: number;
  currentInnings: 1 | 2;
  currentOver: number;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  result: string | null;
  lastSeq: number;
}

export function isDeliveryLegal(
  ball: Pick<BallRecord, 'isLegal' | 'extraType'>,
): boolean {
  return (
    ball.isLegal && ball.extraType !== 'wide' && ball.extraType !== 'noball'
  );
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function computeRunRate(totalRuns: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number((totalRuns / (legalBalls / 6)).toFixed(2));
}

export function computeStrikeRate(runs: number, ballsFaced: number): number {
  if (ballsFaced <= 0) return 0;
  return Number(((runs / ballsFaced) * 100).toFixed(2));
}

export interface StrikeRotationInput {
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isOverComplete: boolean;
}

export function shouldRotateStrike(input: StrikeRotationInput): boolean {
  let completedRuns = 0;

  switch (input.extraType) {
    case 'none':
    case 'noball':
      completedRuns = input.runsBatter;
      break;
    case 'bye':
    case 'legbye':
      completedRuns = input.runsExtras;
      break;
    case 'wide':
      // Standard wide awards 1 penalty extra; additional runs indicate crossing.
      completedRuns = Math.max(0, input.runsExtras - 1);
      break;
  }

  const swapFromRuns = completedRuns % 2 === 1;
  return input.isOverComplete ? !swapFromRuns : swapFromRuns;
}

export function isBowlerWicket(wicketType: string | null): boolean {
  if (!wicketType) return true;
  return wicketType.trim().toLowerCase() !== 'run out';
}

export function computeInningsScorecard(
  innings: 1 | 2,
  battingTeam: string,
  bowlingTeam: string,
  inningsBalls: readonly BallRecord[],
): InningsScorecard {
  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;

  const batters = new Map<string, BatterStats>();
  const bowlers = new Map<string, BowlerStats>();
  const oversMap = new Map<number, OverTotal>();
  const fallOfWickets: FallOfWicket[] = [];

  const getOrCreateBatter = (name: string): BatterStats => {
    let entry = batters.get(name);
    if (!entry) {
      entry = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: null,
      };
      batters.set(name, entry);
    }
    return entry;
  };

  const getOrCreateBowler = (name: string): BowlerStats => {
    let entry = bowlers.get(name);
    if (!entry) {
      entry = {
        name,
        legalBalls: 0,
        overs: '0.0',
        runsConceded: 0,
        wickets: 0,
        economy: 0,
      };
      bowlers.set(name, entry);
    }
    return entry;
  };

  for (const ball of inningsBalls) {
    const ballRuns = ball.runsBatter + ball.runsExtras;
    const legal = isDeliveryLegal(ball);

    totalRuns += ballRuns;
    if (legal) {
      legalBalls += 1;
    }

    const striker = getOrCreateBatter(ball.striker);
    getOrCreateBatter(ball.nonStriker);

    if (ball.extraType !== 'wide') {
      striker.balls += 1;
    }
    striker.runs += ball.runsBatter;
    if (ball.runsBatter === 4) {
      striker.fours += 1;
    } else if (ball.runsBatter === 6) {
      striker.sixes += 1;
    }

    const bowler = getOrCreateBowler(ball.bowler);
    if (legal) {
      bowler.legalBalls += 1;
    }
    const bowlerExtras =
      ball.extraType === 'bye' || ball.extraType === 'legbye'
        ? 0
        : ball.runsExtras;
    bowler.runsConceded += ball.runsBatter + bowlerExtras;

    let overEntry = oversMap.get(ball.overNum);
    if (!overEntry) {
      overEntry = {
        overNum: ball.overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        complete: false,
      };
      oversMap.set(ball.overNum, overEntry);
    }
    overEntry.runs += ballRuns;
    if (legal) {
      overEntry.legalBalls += 1;
      overEntry.complete = overEntry.legalBalls >= 6;
    }

    if (ball.isWicket) {
      const dismissal = ball.wicketType ?? 'out';
      wickets += 1;
      overEntry.wickets += 1;
      striker.out = true;
      striker.dismissal = dismissal;

      if (isBowlerWicket(ball.wicketType)) {
        bowler.wickets += 1;
      }

      fallOfWickets.push({
        wicketNumber: wickets,
        runs: totalRuns,
        overs: formatOvers(legalBalls),
        batter: ball.striker,
        dismissal,
        seq: ball.seq,
      });
    }
  }

  const battingStats = Array.from(batters.values()).map((batter) => ({
    ...batter,
    strikeRate: computeStrikeRate(batter.runs, batter.balls),
  }));

  const bowlingStats = Array.from(bowlers.values()).map((bowler) => ({
    ...bowler,
    overs: formatOvers(bowler.legalBalls),
    economy: computeRunRate(bowler.runsConceded, bowler.legalBalls),
  }));

  const overTotals = Array.from(oversMap.values()).sort(
    (a, b) => a.overNum - b.overNum,
  );

  return {
    innings,
    battingTeam,
    bowlingTeam,
    totalRuns,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(totalRuns, legalBalls),
    battingStats,
    bowlingStats,
    overTotals,
    fallOfWickets,
  };
}

export function isInningsComplete(
  innings: Pick<InningsScorecard, 'wickets' | 'legalBalls'>,
  oversLimit: number,
): boolean {
  return innings.wickets >= 10 || innings.legalBalls >= oversLimit * 6;
}

export function computeScorecard(
  balls: readonly BallRecord[],
  match: MatchMetadata,
): MatchScorecard {
  const cycleBalls = balls
    .filter((ball) => ball.cycleId === match.cycleId)
    .slice()
    .sort((a, b) => a.seq - b.seq);

  const innings1Balls = cycleBalls.filter((ball) => ball.innings === 1);
  const innings2Balls = cycleBalls.filter((ball) => ball.innings === 2);

  const innings1 = computeInningsScorecard(
    1,
    match.teamA,
    match.teamB,
    innings1Balls,
  );
  const innings2 = computeInningsScorecard(
    2,
    match.teamB,
    match.teamA,
    innings2Balls,
  );

  const innings1Done = isInningsComplete(innings1, match.oversLimit);
  const hasInnings2 = innings2Balls.length > 0;
  const currentInnings: 1 | 2 = hasInnings2 || innings1Done ? 2 : 1;
  const activeInnings = currentInnings === 1 ? innings1 : innings2;

  const target = hasInnings2 || innings1Done ? innings1.totalRuns + 1 : null;
  const requiredRuns =
    target !== null ? Math.max(0, target - innings2.totalRuns) : null;

  let result: string | null = null;
  if (target !== null) {
    if (innings2.totalRuns >= target) {
      const wicketsRemaining = Math.max(0, 10 - innings2.wickets);
      result = `${match.teamB} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`;
    } else if (isInningsComplete(innings2, match.oversLimit)) {
      if (innings2.totalRuns === innings1.totalRuns) {
        result = 'Match tied';
      } else {
        const margin = innings1.totalRuns - innings2.totalRuns;
        result = `${match.teamA} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    }
  }

  const rawCurrentOver = Math.floor(activeInnings.legalBalls / 6) + 1;
  const currentOver = Math.max(1, Math.min(match.oversLimit, rawCurrentOver));

  const lastBall =
    cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1] ?? null : null;
  const activeLastBall =
    currentInnings === 1
      ? innings1Balls[innings1Balls.length - 1] ?? null
      : innings2Balls[innings2Balls.length - 1] ?? null;

  return {
    matchId: match.id,
    cycleId: match.cycleId,
    teamA: match.teamA,
    teamB: match.teamB,
    oversLimit: match.oversLimit,
    status: match.status,
    currentInnings,
    currentOver,
    totalRuns: activeInnings.totalRuns,
    wickets: activeInnings.wickets,
    legalBalls: activeInnings.legalBalls,
    overs: activeInnings.overs,
    runRate: activeInnings.runRate,
    target,
    requiredRuns,
    result,
    innings: {
      1: innings1,
      2: innings2,
    },
    currentBatters: {
      striker: activeLastBall?.striker ?? null,
      nonStriker: activeLastBall?.nonStriker ?? null,
    },
    currentBowler: activeLastBall?.bowler ?? null,
    lastSeq: lastBall?.seq ?? 0,
    lastBall,
  };
}

export function summarizeScorecard(
  scorecard: MatchScorecard,
): MatchScorecardSummary {
  return {
    cycleId: scorecard.cycleId,
    currentInnings: scorecard.currentInnings,
    currentOver: scorecard.currentOver,
    totalRuns: scorecard.totalRuns,
    wickets: scorecard.wickets,
    legalBalls: scorecard.legalBalls,
    overs: scorecard.overs,
    runRate: scorecard.runRate,
    target: scorecard.target,
    result: scorecard.result,
    lastSeq: scorecard.lastSeq,
  };
}
