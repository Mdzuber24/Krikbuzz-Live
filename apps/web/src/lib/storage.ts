import type {
  Ball,
  InningsSummary,
  MatchScorecard,
  Prediction,
  User,
} from './types';

const TOKEN_KEY = 'krikbuzz.auth.token';
const USER_KEY = 'krikbuzz.auth.user';
const ALERTS_KEY = 'krikbuzz.alerts.wickets';

function matchSnapshotKey(matchId: string): string {
  return `krikbuzz.snapshot.${matchId}`;
}

function predictionsKey(matchId: string, userId: string): string {
  return `krikbuzz.predictions.${matchId}.${userId}`;
}

export interface CachedMatchSnapshot {
  scorecard: MatchScorecard;
  lastSeq: number;
  balls: Ball[];
  summaries: InningsSummary[];
  savedAt: string;
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredUser(): User | null {
  try {
    const raw = window.localStorage.getItem(USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function saveAuth(token: string, user: User): void {
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
    window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export function clearAuth(): void {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(USER_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function loadMatchSnapshot(matchId: string): CachedMatchSnapshot | null {
  try {
    const raw = window.localStorage.getItem(matchSnapshotKey(matchId));
    if (!raw) return null;
    return JSON.parse(raw) as CachedMatchSnapshot;
  } catch {
    return null;
  }
}

export function saveMatchSnapshot(
  matchId: string,
  snapshot: CachedMatchSnapshot,
): void {
  try {
    const trimmed: CachedMatchSnapshot = {
      ...snapshot,
      balls: snapshot.balls.slice(-100),
    };
    window.localStorage.setItem(matchSnapshotKey(matchId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage errors.
  }
}

export function loadUserPredictions(
  matchId: string,
  userId: string,
): Prediction[] {
  try {
    const raw = window.localStorage.getItem(predictionsKey(matchId, userId));
    if (!raw) return [];
    return JSON.parse(raw) as Prediction[];
  } catch {
    return [];
  }
}

export function saveUserPredictions(
  matchId: string,
  userId: string,
  items: Prediction[],
): void {
  try {
    window.localStorage.setItem(
      predictionsKey(matchId, userId),
      JSON.stringify(items.slice(-50)),
    );
  } catch {
    // Ignore storage errors.
  }
}

export function getWicketAlertsEnabled(): boolean {
  try {
    return window.localStorage.getItem(ALERTS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setWicketAlertsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(ALERTS_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}
