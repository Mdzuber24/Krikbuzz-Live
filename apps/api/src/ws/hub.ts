import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { createPubSubRedisClient } from '../db/redis.js';
import type { Ball } from '../db/schema.js';
import {
  ballService as defaultBallService,
  onBallRecorded,
  type BallService,
} from '../services/ballService.js';
import {
  computeScorecard,
  type MatchScorecard,
} from '../services/cricketEngine.js';

import { setRealtimePublisher } from '../services/realtimeBus.js';

export const WS_PATH = '/ws';
export const MAX_BUFFERED_BYTES = 1_000_000;
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const REDIS_CHANNEL_PREFIX = 'krikbuzz:match:';
export const REDIS_CHANNEL_PATTERN = `${REDIS_CHANNEL_PREFIX}*`;

const wsQuerySchema = z.object({
  matchId: z.string().trim().min(1),
  since: z.coerce.number().int().min(0).default(0),
});

export interface WsBallEvent {
  type: 'ball';
  seq: number;
  matchId: string;
  data: Ball;
  scorecard: MatchScorecard;
  emittedAt?: string;
}

interface PubSubEnvelope {
  originInstanceId: string;
  event: WsEvent;
}

export interface WsChatMessageData {
  id: number;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface WsLeaderboardEntryData {
  rank: number;
  userId: string;
  name: string;
  points: number;
  correctPredictions: number;
}

export interface WsChatEvent {
  type: 'chat';
  matchId: string;
  message?: WsChatMessageData;
  data?: Record<string, unknown>;
}

export interface WsCommentaryEvent {
  type: 'commentary';
  matchId: string;
  seq: number;
  commentary?: string;
  data?: Record<string, unknown>;
}

export interface WsInningsSummaryEvent {
  type: 'innings_summary';
  matchId: string;
  innings?: 1 | 2;
  summary?: string;
  highlights?: [string, string, string];
  data?: Record<string, unknown>;
}

export interface WsLeaderboardEvent {
  type: 'leaderboard';
  matchId: string;
  leaderboard?: WsLeaderboardEntryData[];
  data?: Record<string, unknown>;
}

export type WsEvent =
  | WsBallEvent
  | WsChatEvent
  | WsCommentaryEvent
  | WsInningsSummaryEvent
  | WsLeaderboardEvent;

export type ClientState = 'REPLAYING' | 'LIVE';

interface ClientConnection {
  ws: WebSocket;
  matchId: string;
  state: ClientState;
  liveBuffer: WsEvent[];
  lastSentSeq: number;
  isAlive: boolean;
}

export interface RedisPubSubAdapter {
  connect(): Promise<boolean>;
  isReady(): boolean;
  publish(channel: string, message: string): Promise<void>;
  subscribe(
    pattern: string,
    onMessage: (channel: string, message: string) => void,
  ): Promise<void>;
  close(): Promise<void>;
}

function createIoRedisPubSubAdapter(): RedisPubSubAdapter {
  let publisher: Redis | null = null;
  let subscriber: Redis | null = null;
  let subscriberReady = false;
  let publisherReady = false;

  const ensureClients = (): { pub: Redis; sub: Redis } => {
    if (!publisher) {
      publisher = createPubSubRedisClient();
      publisher.on('ready', () => {
        publisherReady = true;
      });
      publisher.on('close', () => {
        publisherReady = false;
      });
      publisher.on('end', () => {
        publisherReady = false;
      });
    }
    if (!subscriber) {
      subscriber = createPubSubRedisClient();
      subscriber.on('ready', () => {
        subscriberReady = true;
      });
      subscriber.on('close', () => {
        subscriberReady = false;
      });
      subscriber.on('end', () => {
        subscriberReady = false;
      });
    }
    return { pub: publisher, sub: subscriber };
  };

  return {
    async connect(): Promise<boolean> {
      const { pub, sub } = ensureClients();
      try {
        if (pub.status === 'wait') {
          await pub.connect();
        }
        if (sub.status === 'wait') {
          await sub.connect();
        }
        publisherReady = pub.status === 'ready';
        subscriberReady = sub.status === 'ready';
        return publisherReady && subscriberReady;
      } catch {
        publisherReady = false;
        subscriberReady = false;
        return false;
      }
    },

    isReady(): boolean {
      return publisherReady && subscriberReady;
    },

    async publish(channel: string, message: string): Promise<void> {
      const { pub } = ensureClients();
      await pub.publish(channel, message);
    },

    async subscribe(
      pattern: string,
      onMessage: (channel: string, message: string) => void,
    ): Promise<void> {
      const { sub } = ensureClients();
      sub.on('pmessage', (_matchedPattern: string, channel: string, msg: string) => {
        onMessage(channel, msg);
      });
      await sub.psubscribe(pattern);
    },

    async close(): Promise<void> {
      publisherReady = false;
      subscriberReady = false;
      const toClose = [publisher, subscriber];
      publisher = null;
      subscriber = null;

      await Promise.all(
        toClose.map(async (client) => {
          if (!client) return;
          try {
            if (client.status === 'ready' || client.status === 'connecting') {
              await client.quit();
            } else {
              client.disconnect();
            }
          } catch {
            client.disconnect();
          }
        }),
      );
    },
  };
}

function isWsEvent(value: unknown): value is WsEvent {
  if (typeof value !== 'object' || value === null) return false;
  if (!('type' in value) || typeof value.type !== 'string') return false;
  if (!('matchId' in value) || typeof value.matchId !== 'string') return false;
  if (value.type === 'ball') {
    return (
      'seq' in value &&
      typeof value.seq === 'number' &&
      Number.isInteger(value.seq) &&
      'data' in value &&
      'scorecard' in value
    );
  }
  return (
    value.type === 'chat' ||
    value.type === 'commentary' ||
    value.type === 'innings_summary' ||
    value.type === 'leaderboard'
  );
}

function parseConnectionQuery(
  rawUrl: string | undefined,
): { matchId: string; since: number } | null {
  try {
    const parsedUrl = new URL(rawUrl ?? WS_PATH, 'http://localhost');
    const rawMatchId = parsedUrl.searchParams.get('matchId');
    const rawSince = parsedUrl.searchParams.get('since') ?? '0';

    const result = wsQuerySchema.safeParse({
      matchId: rawMatchId ?? '',
      since: rawSince,
    });
    if (!result.success) {
      return null;
    }
    return result.data;
  } catch {
    return null;
  }
}

export interface WsHub {
  publishMatchEvent(matchId: string, event: WsEvent): Promise<void>;
  publishBall(ball: Ball): Promise<void>;
  publishChat(matchId: string, data: Record<string, unknown>): Promise<void>;
  publishCommentary(
    matchId: string,
    seq: number,
    data: Record<string, unknown>,
  ): Promise<void>;
  publishInningsSummary(
    matchId: string,
    data: Record<string, unknown>,
  ): Promise<void>;
  publishLeaderboard(
    matchId: string,
    data: Record<string, unknown>,
  ): Promise<void>;
  getRoomSize(matchId: string): number;
  close(): Promise<void>;
}

export interface CreateWsHubOptions {
  server: HttpServer;
  ballService?: BallService;
  pubSub?: RedisPubSubAdapter;
  heartbeatIntervalMs?: number;
  subscribeToBallEvents?: boolean;
  instanceId?: string;
}

export async function createWsHub(options: CreateWsHubOptions): Promise<WsHub> {
  const ballsSvc = options.ballService ?? defaultBallService;
  const pubSub = options.pubSub ?? createIoRedisPubSubAdapter();
  const heartbeatMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const instanceId = options.instanceId ?? randomUUID();

  const rooms = new Map<string, Set<ClientConnection>>();
  const wss = new WebSocketServer({
    server: options.server,
    path: WS_PATH,
  });

  function addClientToRoom(client: ClientConnection): void {
    let room = rooms.get(client.matchId);
    if (!room) {
      room = new Set<ClientConnection>();
      rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  function removeClientFromRoom(client: ClientConnection): void {
    const room = rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      rooms.delete(client.matchId);
    }
  }

  function safeSend(client: ClientConnection, frame: string): boolean {
    if (client.ws.readyState !== WebSocket.OPEN) {
      removeClientFromRoom(client);
      return false;
    }

    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      client.ws.terminate();
      removeClientFromRoom(client);
      return false;
    }

    try {
      client.ws.send(frame);
      return true;
    } catch {
      client.ws.terminate();
      removeClientFromRoom(client);
      return false;
    }
  }

  function fanOutToRoom(matchId: string, event: WsEvent): void {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    // Serialize once per fan-out cycle to keep delivery latency minimal.
    const frame = JSON.stringify(event);

    for (const client of Array.from(room)) {
      if (client.state === 'REPLAYING') {
        client.liveBuffer.push(event);
        continue;
      }

      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) {
          continue;
        }
        if (safeSend(client, frame)) {
          client.lastSentSeq = event.seq;
        }
      } else {
        safeSend(client, frame);
      }
    }
  }

  async function publishMatchEvent(
    matchId: string,
    event: WsEvent,
  ): Promise<void> {
    // 1. Local-first fan-out immediately (0ms network hop).
    fanOutToRoom(matchId, event);

    // 2. Async Redis Pub/Sub broadcast for multi-instance fan-out (G1).
    if (pubSub.isReady()) {
      const envelope: PubSubEnvelope = {
        originInstanceId: instanceId,
        event,
      };
      void pubSub
        .publish(`${REDIS_CHANNEL_PREFIX}${matchId}`, JSON.stringify(envelope))
        .catch(() => {
          // Local clients already received the frame.
        });
    }
  }

  async function publishBall(ball: Ball): Promise<void> {
    let scorecard: MatchScorecard | null = null;
    if (ballsSvc.getScorecardSnapshot) {
      scorecard = await ballsSvc.getScorecardSnapshot(ball.matchId);
    }

    if (!scorecard) {
      const match = await ballsSvc.getMatchById(ball.matchId);
      if (!match) return;
      const cycleBalls = await ballsSvc.getBallsForCycle(
        match.id,
        match.cycleId,
      );
      scorecard = computeScorecard(cycleBalls, match);
    }

    const event: WsBallEvent = {
      type: 'ball',
      seq: ball.seq,
      matchId: ball.matchId,
      data: ball,
      scorecard,
      emittedAt: new Date().toISOString(),
    };

    await publishMatchEvent(ball.matchId, event);
  }

  async function handleConnection(
    ws: WebSocket,
    req: IncomingMessage,
  ): Promise<void> {
    const query = parseConnectionQuery(req.url);
    if (!query) {
      ws.close(1008, 'Missing or invalid matchId or since parameter');
      return;
    }

    const { matchId, since } = query;
    const client: ClientConnection = {
      ws,
      matchId,
      state: 'REPLAYING',
      liveBuffer: [],
      lastSentSeq: since,
      isAlive: true,
    };

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      removeClientFromRoom(client);
    });

    ws.on('error', () => {
      removeClientFromRoom(client);
    });

    // Immediately join the room in REPLAYING state before awaiting replay query.
    addClientToRoom(client);

    try {
      const [missedBalls, match] = await Promise.all([
        ballsSvc.getBallsSince(matchId, since),
        ballsSvc.getMatchCached
          ? ballsSvc.getMatchCached(matchId)
          : ballsSvc.getMatchById(matchId),
      ]);

      if (ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        return;
      }

      if (!match) {
        removeClientFromRoom(client);
        ws.close(1008, 'Match not found');
        return;
      }

      let currentScorecard: MatchScorecard | null = null;
      if (ballsSvc.getScorecardSnapshot) {
        currentScorecard = await ballsSvc.getScorecardSnapshot(match.id);
      }
      if (!currentScorecard) {
        const cycleBalls = await ballsSvc.getBallsForCycle(
          match.id,
          match.cycleId,
        );
        currentScorecard = computeScorecard(cycleBalls, match);
      }

      if (ws.readyState !== WebSocket.OPEN) {
        removeClientFromRoom(client);
        return;
      }

      const sortedMissed = missedBalls.slice().sort((a, b) => a.seq - b.seq);

      for (const ball of sortedMissed) {
        if (ball.seq <= client.lastSentSeq) {
          continue;
        }
        const event: WsBallEvent = {
          type: 'ball',
          seq: ball.seq,
          matchId,
          data: ball,
          scorecard: currentScorecard,
          emittedAt: new Date().toISOString(),
        };
        if (!safeSend(client, JSON.stringify(event))) {
          return;
        }
        client.lastSentSeq = ball.seq;
      }

      // Drain buffered live events, deduplicating ball overlap by seq > lastSentSeq.
      const buffered = client.liveBuffer.splice(0, client.liveBuffer.length);
      const bufferedBalls = buffered
        .filter((e): e is WsBallEvent => e.type === 'ball')
        .sort((a, b) => a.seq - b.seq);
      const bufferedOther = buffered.filter((e) => e.type !== 'ball');

      for (const ballEvent of bufferedBalls) {
        if (ballEvent.seq <= client.lastSentSeq) {
          continue;
        }
        if (!safeSend(client, JSON.stringify(ballEvent))) {
          return;
        }
        client.lastSentSeq = ballEvent.seq;
      }

      for (const otherEvent of bufferedOther) {
        if (!safeSend(client, JSON.stringify(otherEvent))) {
          return;
        }
      }

      client.state = 'LIVE';
    } catch {
      removeClientFromRoom(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay failed');
      }
    }
  }

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    void handleConnection(ws, req);
  });

  const heartbeatTimer = setInterval(() => {
    for (const room of Array.from(rooms.values())) {
      for (const client of Array.from(room)) {
        if (!client.isAlive) {
          client.ws.terminate();
          removeClientFromRoom(client);
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }
  }, heartbeatMs);
  heartbeatTimer.unref?.();

  const redisConnected = await pubSub.connect();
  if (redisConnected) {
    try {
      await pubSub.subscribe(REDIS_CHANNEL_PATTERN, (channel, rawMessage) => {
        if (!channel.startsWith(REDIS_CHANNEL_PREFIX)) return;
        const matchId = channel.slice(REDIS_CHANNEL_PREFIX.length);
        if (!matchId) return;

        try {
          const parsed: unknown = JSON.parse(rawMessage);
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            'originInstanceId' in parsed &&
            typeof parsed.originInstanceId === 'string' &&
            'event' in parsed
          ) {
            if (parsed.originInstanceId === instanceId) {
              // Skip self-originated echo; local clients already received immediate fan-out.
              return;
            }
            if (isWsEvent(parsed.event)) {
              if (parsed.event.type === 'ball') {
                ballsSvc.applyExternalBall?.(
                  parsed.event.data,
                  parsed.event.scorecard,
                );
              }
              fanOutToRoom(matchId, parsed.event);
            }
            return;
          }

          if (isWsEvent(parsed)) {
            if (parsed.type === 'ball') {
              ballsSvc.applyExternalBall?.(parsed.data, parsed.scorecard);
            }
            fanOutToRoom(matchId, parsed);
          }
        } catch {
          // Ignore malformed Pub/Sub payloads.
        }
      });
    } catch {
      // Gracefully operate with local fan-out if psubscribe fails.
    }
  }

  const unsubscribeBalls =
    options.subscribeToBallEvents !== false
      ? onBallRecorded((ball) => publishBall(ball))
      : () => {};

  setRealtimePublisher(publishMatchEvent);

  return {
    publishMatchEvent,
    publishBall,
    async publishChat(matchId, data) {
      await publishMatchEvent(matchId, { type: 'chat', matchId, data });
    },
    async publishCommentary(matchId, seq, data) {
      await publishMatchEvent(matchId, {
        type: 'commentary',
        matchId,
        seq,
        data,
      });
    },
    async publishInningsSummary(matchId, data) {
      await publishMatchEvent(matchId, {
        type: 'innings_summary',
        matchId,
        data,
      });
    },
    async publishLeaderboard(matchId, data) {
      await publishMatchEvent(matchId, { type: 'leaderboard', matchId, data });
    },
    getRoomSize(matchId: string): number {
      return rooms.get(matchId)?.size ?? 0;
    },
    async close(): Promise<void> {
      setRealtimePublisher(null);
      unsubscribeBalls();
      clearInterval(heartbeatTimer);

      for (const room of Array.from(rooms.values())) {
        for (const client of Array.from(room)) {
          client.ws.terminate();
        }
      }
      rooms.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      await pubSub.close();
    },
  };
}
