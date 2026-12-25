import type { Ball, Match } from '../db/schema.js';
import {
  ballService as defaultBallService,
  type BallService,
  type RecordBallInput,
} from './ballService.js';
import {
  shouldRotateStrike,
  type ExtraType,
} from './cricketEngine.js';

export const DEMO_MATCH_ID = 'demo';
export const SIMULATOR_INTERVAL_MS = 2500;

export const INDIA_SQUAD: readonly string[] = [
  'Rohit Sharma',
  'Yashasvi Jaiswal',
  'Virat Kohli',
  'Suryakumar Yadav',
  'Rishabh Pant',
  'Hardik Pandya',
  'Ravindra Jadeja',
  'Axar Patel',
  'Jasprit Bumrah',
  'Arshdeep Singh',
  'Kuldeep Yadav',
];

export const AUSTRALIA_SQUAD: readonly string[] = [
  'Travis Head',
  'Mitchell Marsh',
  'David Warner',
  'Glenn Maxwell',
  'Marcus Stoinis',
  'Tim David',
  'Matthew Wade',
  'Pat Cummins',
  'Mitchell Starc',
  'Adam Zampa',
  'Josh Hazlewood',
];

const WICKET_TYPES: readonly string[] = [
  'caught',
  'bowled',
  'lbw',
  'stumped',
  'run out',
];

export interface GeneratedDelivery {
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isWicket: boolean;
  wicketType: string | null;
}

export function generateDelivery(
  rng: () => number = Math.random,
): GeneratedDelivery {
  const roll = rng();

  if (roll < 0.28) {
    return {
      isLegal: true,
      runsBatter: 0,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.58) {
    return {
      isLegal: true,
      runsBatter: 1,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.68) {
    return {
      isLegal: true,
      runsBatter: 2,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.7) {
    return {
      isLegal: true,
      runsBatter: 3,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.82) {
    return {
      isLegal: true,
      runsBatter: 4,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.88) {
    return {
      isLegal: true,
      runsBatter: 6,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.92) {
    return {
      isLegal: false,
      runsBatter: 0,
      runsExtras: 1,
      extraType: 'wide',
      isWicket: false,
      wicketType: null,
    };
  }
  if (roll < 0.95) {
    const offBat = rng() < 0.5 ? 0 : 1;
    return {
      isLegal: false,
      runsBatter: offBat,
      runsExtras: 1,
      extraType: 'noball',
      isWicket: false,
      wicketType: null,
    };
  }

  const wicketIdx = Math.min(
    WICKET_TYPES.length - 1,
    Math.floor(rng() * WICKET_TYPES.length),
  );
  return {
    isLegal: true,
    runsBatter: 0,
    runsExtras: 0,
    extraType: 'none',
    isWicket: true,
    wicketType: WICKET_TYPES[wicketIdx] ?? 'caught',
  };
}

function buildSquads(match: Match): {
  teamA: readonly string[];
  teamB: readonly string[];
} {
  if (match.id === DEMO_MATCH_ID) {
    return {
      teamA: INDIA_SQUAD,
      teamB: AUSTRALIA_SQUAD,
    };
  }

  const makeSquad = (team: string): string[] =>
    Array.from({ length: 11 }, (_, idx) => `${team} Player ${idx + 1}`);

  return {
    teamA: makeSquad(match.teamA),
    teamB: makeSquad(match.teamB),
  };
}

function defaultCommentary(
  delivery: GeneratedDelivery,
  striker: string,
  bowler: string,
): string {
  if (delivery.isWicket) {
    return `WICKET! ${bowler} gets ${striker} (${delivery.wicketType ?? 'out'}).`;
  }
  if (delivery.extraType === 'wide') {
    return `${bowler} bowls a wide outside the tramline.`;
  }
  if (delivery.extraType === 'noball') {
    return `No-ball from ${bowler}! Free hit coming up.`;
  }
  if (delivery.runsBatter === 6) {
    return `SIX! ${striker} launches ${bowler} over the ropes!`;
  }
  if (delivery.runsBatter === 4) {
    return `FOUR! Crisp boundary by ${striker} off ${bowler}.`;
  }
  if (delivery.runsBatter === 0) {
    return `Dot ball. ${bowler} keeps it tight to ${striker}.`;
  }
  return `${striker} takes ${delivery.runsBatter} run${delivery.runsBatter === 1 ? '' : 's'} off ${bowler}.`;
}

interface SimulatorMatchState {
  matchId: string;
  oversLimit: number;
  cycleId: number;
  innings: 1 | 2;
  overNum: number;
  legalBallInOver: number;
  wickets: number;
  totalRuns: number;
  target: number | null;
  teamASquad: readonly string[];
  teamBSquad: readonly string[];
  striker: string;
  nonStriker: string;
  nextBatterIdx: number;
  bowlerIdx: number;
}

function createInningsStartState(
  match: Match,
  cycleId: number,
  innings: 1 | 2,
  target: number | null,
): SimulatorMatchState {
  const squads = buildSquads(match);
  const battingSquad = innings === 1 ? squads.teamA : squads.teamB;

  return {
    matchId: match.id,
    oversLimit: match.oversLimit,
    cycleId,
    innings,
    overNum: 1,
    legalBallInOver: 0,
    wickets: 0,
    totalRuns: 0,
    target,
    teamASquad: squads.teamA,
    teamBSquad: squads.teamB,
    striker: battingSquad[0] ?? 'Batter 1',
    nonStriker: battingSquad[1] ?? 'Batter 2',
    nextBatterIdx: 2,
    bowlerIdx: 10,
  };
}

function getBattingSquad(state: SimulatorMatchState): readonly string[] {
  return state.innings === 1 ? state.teamASquad : state.teamBSquad;
}

function getBowlingSquad(state: SimulatorMatchState): readonly string[] {
  return state.innings === 1 ? state.teamBSquad : state.teamASquad;
}

function hydrateStateFromBalls(
  match: Match,
  cycleBalls: readonly Ball[],
): SimulatorMatchState {
  let state = createInningsStartState(match, match.cycleId, 1, null);

  for (const ball of cycleBalls) {
    if (ball.innings === 2 && state.innings === 1) {
      state = createInningsStartState(
        match,
        match.cycleId,
        2,
        state.totalRuns + 1,
      );
    }

    state.overNum = ball.overNum;
    state.legalBallInOver = ball.isLegal
      ? ball.legalBallInOver
      : state.legalBallInOver;
    state.totalRuns += ball.runsBatter + ball.runsExtras;
    state.striker = ball.striker;
    state.nonStriker = ball.nonStriker;

    const bowlingSquad = getBowlingSquad(state);
    const matchedBowler = bowlingSquad.indexOf(ball.bowler);
    if (matchedBowler >= 0) {
      state.bowlerIdx = matchedBowler;
    }

    const isOverComplete = ball.isLegal && ball.legalBallInOver === 6;

    if (ball.isWicket) {
      state.wickets += 1;
      const battingSquad = getBattingSquad(state);
      if (state.wickets < 10 && state.nextBatterIdx < battingSquad.length) {
        state.striker = battingSquad[state.nextBatterIdx] ?? state.striker;
        state.nextBatterIdx += 1;
      }
    }

    if (
      shouldRotateStrike({
        runsBatter: ball.runsBatter,
        runsExtras: ball.runsExtras,
        extraType: ball.extraType,
        isOverComplete,
      })
    ) {
      const prevStriker = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = prevStriker;
    }

    if (isOverComplete) {
      state.overNum += 1;
      state.legalBallInOver = 0;
      state.bowlerIdx = Math.max(6, state.bowlerIdx - 1);
      if (state.bowlerIdx < 6) {
        state.bowlerIdx = 10;
      }
    }

    if (
      state.innings === 1 &&
      (state.wickets >= 10 ||
        (state.overNum > match.oversLimit && state.legalBallInOver === 0))
    ) {
      state = createInningsStartState(
        match,
        match.cycleId,
        2,
        state.totalRuns + 1,
      );
    }
  }

  return state;
}

export class MatchNotFoundError extends Error {
  constructor(matchId: string) {
    super(`Match "${matchId}" not found`);
    this.name = 'MatchNotFoundError';
  }
}

export interface SimulatorController {
  simulateSingleBall(matchId: string): Promise<Ball>;
  startDemoSimulator(intervalMs?: number): void;
  stopDemoSimulator(): void;
  isRunning(): boolean;
}

export interface CreateSimulatorOptions {
  ballService?: BallService;
  rng?: () => number;
}

export function createSimulator(
  options: CreateSimulatorOptions = {},
): SimulatorController {
  const service = options.ballService ?? defaultBallService;
  const rng = options.rng ?? Math.random;

  const states = new Map<string, SimulatorMatchState>();
  const pendingByMatch = new Map<string, Promise<Ball>>();

  let timer: NodeJS.Timeout | null = null;
  let ticking = false;

  async function ensureState(matchId: string): Promise<SimulatorMatchState> {
    const match = await service.getMatchById(matchId);
    if (!match) {
      throw new MatchNotFoundError(matchId);
    }

    const existing = states.get(matchId);
    if (existing && existing.cycleId === match.cycleId) {
      existing.oversLimit = match.oversLimit;
      return existing;
    }

    const cycleBalls = await service.getBallsForCycle(matchId, match.cycleId);
    const hydrated = hydrateStateFromBalls(match, cycleBalls);
    states.set(matchId, hydrated);
    return hydrated;
  }

  async function advanceMatchStateAfterBall(
    match: Match,
    state: SimulatorMatchState,
    delivery: GeneratedDelivery,
    nextLegalBallInOver: number,
  ): Promise<void> {
    state.totalRuns += delivery.runsBatter + delivery.runsExtras;
    if (delivery.isWicket) {
      state.wickets += 1;
    }
    if (delivery.isLegal) {
      state.legalBallInOver = nextLegalBallInOver;
    }

    const isOverComplete = delivery.isLegal && nextLegalBallInOver === 6;
    const isAllOut = state.wickets >= 10;
    const isOversExhausted =
      state.overNum >= state.oversLimit && isOverComplete;
    const isTargetChased =
      state.innings === 2 &&
      state.target !== null &&
      state.totalRuns >= state.target;

    if (isAllOut || isOversExhausted || isTargetChased) {
      if (state.innings === 1) {
        const nextState = createInningsStartState(
          match,
          state.cycleId,
          2,
          state.totalRuns + 1,
        );
        states.set(match.id, nextState);
        return;
      }

      // Loop to a fresh match cycle while keeping ball seq strictly monotonic.
      const nextCycleId = state.cycleId + 1;
      await service.updateMatchCycle(match.id, nextCycleId);
      const nextState = createInningsStartState(match, nextCycleId, 1, null);
      states.set(match.id, nextState);
      return;
    }

    if (delivery.isWicket) {
      const battingSquad = getBattingSquad(state);
      if (state.nextBatterIdx < battingSquad.length) {
        state.striker = battingSquad[state.nextBatterIdx] ?? state.striker;
        state.nextBatterIdx += 1;
      }
    }

    if (
      shouldRotateStrike({
        runsBatter: delivery.runsBatter,
        runsExtras: delivery.runsExtras,
        extraType: delivery.extraType,
        isOverComplete,
      })
    ) {
      const prevStriker = state.striker;
      state.striker = state.nonStriker;
      state.nonStriker = prevStriker;
    }

    if (isOverComplete) {
      state.overNum += 1;
      state.legalBallInOver = 0;
      state.bowlerIdx = state.bowlerIdx <= 6 ? 10 : state.bowlerIdx - 1;
    }
  }

  async function executeSingleBall(matchId: string): Promise<Ball> {
    const match = await service.getMatchById(matchId);
    if (!match) {
      throw new MatchNotFoundError(matchId);
    }

    const state = await ensureState(matchId);
    const delivery = generateDelivery(rng);
    const bowlingSquad = getBowlingSquad(state);
    const bowler = bowlingSquad[state.bowlerIdx] ?? bowlingSquad[0] ?? 'Bowler';
    const striker = state.striker;
    const nonStriker = state.nonStriker;

    const nextLegalBallInOver = delivery.isLegal
      ? Math.min(6, state.legalBallInOver + 1)
      : state.legalBallInOver;

    const input: RecordBallInput = {
      cycleId: state.cycleId,
      innings: state.innings,
      overNum: state.overNum,
      legalBallInOver: nextLegalBallInOver,
      isLegal: delivery.isLegal,
      runsBatter: delivery.runsBatter,
      runsExtras: delivery.runsExtras,
      extraType: delivery.extraType,
      isWicket: delivery.isWicket,
      wicketType: delivery.wicketType,
      striker,
      nonStriker,
      bowler,
      commentary: defaultCommentary(delivery, striker, bowler),
    };

    const recorded = await service.recordBall(matchId, input);
    await advanceMatchStateAfterBall(match, state, delivery, nextLegalBallInOver);
    return recorded;
  }

  function simulateSingleBall(matchId: string): Promise<Ball> {
    const previous = pendingByMatch.get(matchId) ?? Promise.resolve();
    const run = previous.then(
      () => executeSingleBall(matchId),
      () => executeSingleBall(matchId),
    );
    pendingByMatch.set(matchId, run);
    run.finally(() => {
      if (pendingByMatch.get(matchId) === run) {
        pendingByMatch.delete(matchId);
      }
    });
    return run;
  }

  function startDemoSimulator(intervalMs = SIMULATOR_INTERVAL_MS): void {
    if (timer) return;

    timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      void simulateSingleBall(DEMO_MATCH_ID)
        .catch(() => {
          // Swallow tick errors so the simulator keeps retrying while DB comes online.
        })
        .finally(() => {
          ticking = false;
        });
    }, intervalMs);
  }

  function stopDemoSimulator(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    simulateSingleBall,
    startDemoSimulator,
    stopDemoSimulator,
    isRunning: () => timer !== null,
  };
}

export const simulator: SimulatorController = createSimulator();

export function simulateSingleBall(matchId: string): Promise<Ball> {
  return simulator.simulateSingleBall(matchId);
}

export function startDemoSimulator(intervalMs = SIMULATOR_INTERVAL_MS): void {
  simulator.startDemoSimulator(intervalMs);
}

export function stopDemoSimulator(): void {
  simulator.stopDemoSimulator();
}
