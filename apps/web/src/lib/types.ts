export type UserRole = 'fan' | 'admin';
export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';
export type MatchStatus = 'live' | 'completed';
export type PredictionBucket = '0-5' | '6-10' | '11+';
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface Match {
  id: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  cycleId: number;
  status: MatchStatus;
  createdAt?: string;
}

export interface Ball {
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
  createdAt?: string;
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
  lastBall: Ball | null;
}

export interface MatchDetailResponse {
  match: Match;
  scorecard: MatchScorecard;
}

export interface Prediction {
  id: string;
  matchId: string;
  cycleId: number;
  userId: string;
  innings: number;
  overNum: number;
  bucket: PredictionBucket;
  pointsAwarded: number | null;
  createdAt?: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correctPredictions: number;
}

export interface ChatMessage {
  id: number;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummary {
  innings: 1 | 2;
  summary: string;
  highlights: [string, string, string];
  cycleId?: number;
}

export type WsFrame =
  | {
      type: 'ball';
      seq: number;
      matchId: string;
      data: Ball;
      scorecard: MatchScorecard;
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      commentary?: string;
    }
  | {
      type: 'chat';
      matchId: string;
      message?: ChatMessage;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      leaderboard?: LeaderboardEntry[];
    }
  | {
      type: 'innings_summary';
      matchId: string;
      innings?: 1 | 2;
      summary?: string;
      highlights?: [string, string, string];
    };
