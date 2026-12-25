import { API_URL } from './env';
import { getStoredToken } from './storage';
import type {
  AuthResponse,
  Ball,
  ChatMessage,
  LeaderboardEntry,
  MatchDetailResponse,
  Prediction,
  PredictionBucket,
  User,
} from './types';

export interface HealthResponse {
  status: 'ok';
}

export class ApiError extends Error {
  readonly status: number;
  readonly reason?: string;

  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.reason = reason;
  }
}

interface ErrorPayload {
  error?: string;
  reason?: string;
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);

  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    let reason: string | undefined;
    try {
      const payload = (await response.json()) as ErrorPayload;
      if (payload.error) message = payload.error;
      if (payload.reason) reason = payload.reason;
    } catch {
      // Non-JSON error body.
    }
    throw new ApiError(response.status, message, reason);
  }

  return (await response.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return apiRequest<HealthResponse>('/api/health', { signal });
}

export function signup(input: {
  email: string;
  password: string;
  name: string;
}): Promise<AuthResponse> {
  return apiRequest<AuthResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function login(input: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  return apiRequest<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function fetchMe(signal?: AbortSignal): Promise<{ user: User }> {
  return apiRequest<{ user: User }>('/api/auth/me', { signal });
}

export function fetchMatchDetail(
  matchId: string,
  signal?: AbortSignal,
): Promise<MatchDetailResponse> {
  return apiRequest<MatchDetailResponse>(
    `/api/matches/${encodeURIComponent(matchId)}`,
    { signal },
  );
}

export function fetchBallsSince(
  matchId: string,
  sinceSeq: number,
  signal?: AbortSignal,
): Promise<{ balls: Ball[] }> {
  return apiRequest<{ balls: Ball[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(String(sinceSeq))}`,
    { signal },
  );
}

export function simulateSingleBall(matchId: string): Promise<{ ball: Ball }> {
  return apiRequest<{ ball: Ball }>(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { method: 'POST' },
  );
}

export function submitPrediction(
  matchId: string,
  input: { innings: number; over: number; bucket: PredictionBucket },
): Promise<{ prediction: Prediction }> {
  return apiRequest<{ prediction: Prediction }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function fetchLeaderboard(
  matchId: string,
  signal?: AbortSignal,
): Promise<{ leaderboard: LeaderboardEntry[] }> {
  return apiRequest<{ leaderboard: LeaderboardEntry[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    { signal },
  );
}

export function fetchChatMessages(
  matchId: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<{ messages: ChatMessage[] }> {
  return apiRequest<{ messages: ChatMessage[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${encodeURIComponent(String(limit))}`,
    { signal },
  );
}

export function postChatMessage(
  matchId: string,
  text: string,
): Promise<{ message: ChatMessage }> {
  return apiRequest<{ message: ChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: 'POST',
      body: JSON.stringify({ text }),
    },
  );
}

export function askMatch(
  matchId: string,
  question: string,
): Promise<{ answer: string }> {
  return apiRequest<{ answer: string }>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    {
      method: 'POST',
      body: JSON.stringify({ question }),
    },
  );
}
