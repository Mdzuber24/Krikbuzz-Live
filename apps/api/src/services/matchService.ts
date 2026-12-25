import type { Ball, Match } from '../db/schema.js';
import {
  ballService as defaultBallService,
  type BallService,
} from './ballService.js';
import {
  computeScorecard,
  summarizeScorecard,
  type MatchScorecard,
  type MatchScorecardSummary,
} from './cricketEngine.js';
import {
  MatchNotFoundError,
  simulator as defaultSimulator,
  type SimulatorController,
} from './simulator.js';

export interface MatchListItem {
  id: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  cycleId: number;
  status: Match['status'];
  createdAt: Date;
  scorecard: MatchScorecardSummary;
}

export interface MatchDetail {
  match: Match;
  scorecard: MatchScorecard;
}

export interface MatchService {
  listMatches(): Promise<MatchListItem[]>;
  getMatchDetail(matchId: string): Promise<MatchDetail>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]>;
  simulateBall(matchId: string): Promise<Ball>;
}

export function createMatchService(
  ballsSvc: BallService = defaultBallService,
  sim: SimulatorController = defaultSimulator,
): MatchService {
  return {
    async listMatches(): Promise<MatchListItem[]> {
      const allMatches = await ballsSvc.listMatches();
      const items: MatchListItem[] = [];

      for (const match of allMatches) {
        const cycleBalls = await ballsSvc.getBallsForCycle(
          match.id,
          match.cycleId,
        );
        const scorecard = computeScorecard(cycleBalls, match);
        items.push({
          id: match.id,
          teamA: match.teamA,
          teamB: match.teamB,
          oversLimit: match.oversLimit,
          cycleId: match.cycleId,
          status: match.status,
          createdAt: match.createdAt,
          scorecard: summarizeScorecard(scorecard),
        });
      }

      return items;
    },

    async getMatchDetail(matchId: string): Promise<MatchDetail> {
      const match = await ballsSvc.getMatchById(matchId);
      if (!match) {
        throw new MatchNotFoundError(matchId);
      }

      const cycleBalls = await ballsSvc.getBallsForCycle(match.id, match.cycleId);
      const scorecard = computeScorecard(cycleBalls, match);
      return { match, scorecard };
    },

    async getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]> {
      const match = await ballsSvc.getMatchById(matchId);
      if (!match) {
        throw new MatchNotFoundError(matchId);
      }

      return ballsSvc.getBallsSince(matchId, sinceSeq);
    },

    async simulateBall(matchId: string): Promise<Ball> {
      return sim.simulateSingleBall(matchId);
    },
  };
}

export const matchService: MatchService = createMatchService();
