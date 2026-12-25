import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchChatMessages,
  fetchLeaderboard,
  fetchMatchDetail,
} from '../lib/api';
import { WS_URL } from '../lib/env';
import {
  getWicketAlertsEnabled,
  loadMatchSnapshot,
  saveMatchSnapshot,
  setWicketAlertsEnabled,
} from '../lib/storage';
import type {
  Ball,
  ChatMessage,
  ConnectionStatus,
  InningsSummary,
  LeaderboardEntry,
  MatchScorecard,
  WsFrame,
} from '../lib/types';

export interface UseMatchSocketResult {
  scorecard: MatchScorecard | null;
  balls: Ball[];
  leaderboard: LeaderboardEntry[];
  chatMessages: ChatMessage[];
  summaries: InningsSummary[];
  connectionStatus: ConnectionStatus;
  loading: boolean;
  error: string | null;
  lastSeq: number;
  wicketAlertsEnabled: boolean;
  toggleWicketAlerts: () => Promise<void>;
  retry: () => void;
  appendChatMessage: (message: ChatMessage) => void;
}

const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15_000;

function triggerWicketNotification(ball: Ball, scorecard: MatchScorecard): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    const overText = `${Math.max(0, ball.overNum - 1)}.${ball.legalBallInOver}`;
    const dismissal = ball.wicketType ?? 'out';
    const title = `WICKET! ${scorecard.teamA} vs ${scorecard.teamB}`;
    const body = `${ball.striker} ${dismissal} b ${ball.bowler} (${overText}) — ${scorecard.totalRuns}/${scorecard.wickets}`;
    new Notification(title, {
      body,
      icon: '/icon.svg',
      tag: `wicket-${ball.seq}`,
    });
  } catch {
    // Some browsers disallow Notification constructor in certain contexts.
  }
}

export function useMatchSocket(matchId: string): UseMatchSocketResult {
  const initialCacheRef = useRef(loadMatchSnapshot(matchId));

  const ballsMapRef = useRef<Map<number, Ball>>(new Map());
  const lastSeqRef = useRef<number>(initialCacheRef.current?.lastSeq ?? 0);
  const scorecardRef = useRef<MatchScorecard | null>(
    initialCacheRef.current?.scorecard ?? null,
  );
  const summariesRef = useRef<InningsSummary[]>(
    initialCacheRef.current?.summaries ?? [],
  );
  const alertsEnabledRef = useRef<boolean>(getWicketAlertsEnabled());
  const baselineSeqRef = useRef<number>(initialCacheRef.current?.lastSeq ?? 0);
  const openedAtLeastOnceRef = useRef<boolean>(false);
  const retryNonceRef = useRef<number>(0);

  const [scorecard, setScorecard] = useState<MatchScorecard | null>(
    initialCacheRef.current?.scorecard ?? null,
  );
  const [balls, setBalls] = useState<Ball[]>(() => {
    const cached = initialCacheRef.current?.balls ?? [];
    for (const ball of cached) {
      ballsMapRef.current.set(ball.seq, ball);
    }
    return cached;
  });
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>(
    initialCacheRef.current?.summaries ?? [],
  );
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(
    () => (navigator.onLine ? 'connecting' : 'offline'),
  );
  const [loading, setLoading] = useState<boolean>(
    () => initialCacheRef.current === null,
  );
  const [error, setError] = useState<string | null>(null);
  const [lastSeq, setLastSeq] = useState<number>(lastSeqRef.current);
  const [wicketAlertsEnabled, setAlertsState] = useState<boolean>(
    alertsEnabledRef.current,
  );
  const [retryTick, setRetryTick] = useState<number>(0);

  const persistSnapshot = useCallback(
    (nextScorecard: MatchScorecard | null, nextSummaries: InningsSummary[]) => {
      if (!nextScorecard) return;
      const sorted = Array.from(ballsMapRef.current.values()).sort(
        (a, b) => a.seq - b.seq,
      );
      saveMatchSnapshot(matchId, {
        scorecard: nextScorecard,
        lastSeq: lastSeqRef.current,
        balls: sorted,
        summaries: nextSummaries,
        savedAt: new Date().toISOString(),
      });
    },
    [matchId],
  );

  const syncBallsState = useCallback(() => {
    const sorted = Array.from(ballsMapRef.current.values()).sort(
      (a, b) => a.seq - b.seq,
    );
    setBalls(sorted);
  }, []);

  const appendChatMessage = useCallback((message: ChatMessage) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === message.id)) return prev;
      return [...prev.slice(-199), message];
    });
  }, []);

  const toggleWicketAlerts = useCallback(async () => {
    if (alertsEnabledRef.current) {
      alertsEnabledRef.current = false;
      setAlertsState(false);
      setWicketAlertsEnabled(false);
      return;
    }

    if (typeof window === 'undefined' || !('Notification' in window)) {
      return;
    }

    let permission = Notification.permission;
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }
    if (permission === 'granted') {
      alertsEnabledRef.current = true;
      setAlertsState(true);
      setWicketAlertsEnabled(true);
    }
  }, []);

  const retry = useCallback(() => {
    retryNonceRef.current += 1;
    setError(null);
    setRetryTick((t) => t + 1);
  }, []);

  // Load initial REST state (scorecard, leaderboard, chat history).
  useEffect(() => {
    const controller = new AbortController();

    async function loadInitial(): Promise<void> {
      if (!navigator.onLine) {
        setConnectionStatus('offline');
        setLoading(false);
        return;
      }

      try {
        const [detailRes, lbRes, chatRes] = await Promise.all([
          fetchMatchDetail(matchId, controller.signal),
          fetchLeaderboard(matchId, controller.signal).catch(() => ({
            leaderboard: [] as LeaderboardEntry[],
          })),
          fetchChatMessages(matchId, 50, controller.signal).catch(() => ({
            messages: [] as ChatMessage[],
          })),
        ]);

        scorecardRef.current = detailRes.scorecard;
        setScorecard(detailRes.scorecard);
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        if (detailRes.scorecard.lastSeq > baselineSeqRef.current) {
          baselineSeqRef.current = detailRes.scorecard.lastSeq;
        }
        setError(null);
        persistSnapshot(detailRes.scorecard, summariesRef.current);
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!scorecardRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to load match data. Check API connection.',
          );
        }
      } finally {
        setLoading(false);
      }
    }

    void loadInitial();
    return () => controller.abort();
  }, [matchId, retryTick, persistSnapshot]);

  // Connect & maintain resilient WebSocket with exponential backoff + jitter.
  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (!active) return;
      if (!navigator.onLine) {
        setConnectionStatus('offline');
        return;
      }
      setConnectionStatus('reconnecting');
      const exp = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
      const jitter = 0.75 + Math.random() * 0.5;
      const delay = Math.round(exp * jitter);
      attempt += 1;

      clearReconnectTimer();
      reconnectTimer = window.setTimeout(() => {
        connect();
      }, delay);
    };

    const handleFrame = (frame: WsFrame) => {
      if (frame.type === 'ball') {
        const alreadySeen = ballsMapRef.current.has(frame.seq);
        const existing = ballsMapRef.current.get(frame.seq);
        const mergedBall: Ball = existing?.commentary
          ? { ...frame.data, commentary: existing.commentary }
          : frame.data;

        ballsMapRef.current.set(frame.seq, mergedBall);

        if (frame.seq > lastSeqRef.current) {
          lastSeqRef.current = frame.seq;
          setLastSeq(frame.seq);
        }

        scorecardRef.current = frame.scorecard;
        setScorecard(frame.scorecard);
        syncBallsState();
        persistSnapshot(frame.scorecard, summariesRef.current);

        // Fire browser notification only for genuinely new live wickets.
        if (
          !alreadySeen &&
          alertsEnabledRef.current &&
          frame.data.isWicket &&
          frame.seq > baselineSeqRef.current
        ) {
          triggerWicketNotification(frame.data, frame.scorecard);
        }
        if (frame.seq > baselineSeqRef.current && openedAtLeastOnceRef.current) {
          baselineSeqRef.current = frame.seq;
        }
        return;
      }

      if (frame.type === 'commentary' && typeof frame.commentary === 'string') {
        const existing = ballsMapRef.current.get(frame.seq);
        if (existing) {
          ballsMapRef.current.set(frame.seq, {
            ...existing,
            commentary: frame.commentary,
          });
          syncBallsState();
          persistSnapshot(scorecardRef.current, summariesRef.current);
        }
        return;
      }

      if (frame.type === 'leaderboard' && Array.isArray(frame.leaderboard)) {
        setLeaderboard(frame.leaderboard);
        return;
      }

      if (frame.type === 'chat' && frame.message) {
        appendChatMessage(frame.message);
        return;
      }

      if (
        frame.type === 'innings_summary' &&
        frame.innings &&
        frame.summary &&
        frame.highlights
      ) {
        const nextSummary: InningsSummary = {
          innings: frame.innings,
          summary: frame.summary,
          highlights: frame.highlights,
          cycleId: scorecardRef.current?.cycleId,
        };
        const updated = [
          ...summariesRef.current.filter(
            (s) =>
              !(
                s.innings === nextSummary.innings &&
                s.cycleId === nextSummary.cycleId
              ),
          ),
          nextSummary,
        ];
        summariesRef.current = updated;
        setSummaries(updated);
        persistSnapshot(scorecardRef.current, updated);
      }
    };

    const connect = () => {
      if (!active) return;
      if (!navigator.onLine) {
        setConnectionStatus('offline');
        return;
      }

      setConnectionStatus(openedAtLeastOnceRef.current ? 'reconnecting' : 'connecting');

      const url = `${WS_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(String(lastSeqRef.current))}`;
      const ws = new WebSocket(url);
      socket = ws;

      ws.onopen = () => {
        if (!active) {
          ws.close();
          return;
        }
        attempt = 0;
        openedAtLeastOnceRef.current = true;
        setConnectionStatus('live');
        setError(null);
      };

      ws.onmessage = (event: MessageEvent<string>) => {
        if (!active) return;
        try {
          const parsed = JSON.parse(event.data) as WsFrame;
          handleFrame(parsed);
        } catch {
          // Ignore malformed frames.
        }
      };

      ws.onerror = () => {
        // onclose handles backoff reconnect cleanly.
      };

      ws.onclose = () => {
        if (!active) return;
        scheduleReconnect();
      };
    };

    const handleOnline = () => {
      if (!active) return;
      attempt = 0;
      clearReconnectTimer();
      connect();
    };

    const handleOffline = () => {
      if (!active) return;
      clearReconnectTimer();
      setConnectionStatus('offline');
      socket?.close();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connect();

    return () => {
      active = false;
      clearReconnectTimer();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (socket) {
        socket.close();
        socket = null;
      }
    };
  }, [matchId, retryTick, syncBallsState, persistSnapshot, appendChatMessage]);

  return {
    scorecard,
    balls,
    leaderboard,
    chatMessages,
    summaries,
    connectionStatus,
    loading,
    error,
    lastSeq,
    wicketAlertsEnabled,
    toggleWicketAlerts,
    retry,
    appendChatMessage,
  };
}
