import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Ball, Match } from '../db/schema.js';
import {
  createBallService,
  type BallCache,
  type BallRepository,
  type RecordBallInput,
} from '../services/ballService.js';
import {
  REDIS_CHANNEL_PATTERN,
  REDIS_CHANNEL_PREFIX,
  createWsHub,
  type RedisPubSubAdapter,
  type WsHub,
} from '../ws/hub.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeBall(seq: number, matchId = 'demo', cycleId = 1): Ball {
  return {
    id: seq,
    matchId,
    cycleId,
    seq,
    innings: 1,
    overNum: Math.floor((seq - 1) / 6) + 1,
    legalBallInOver: ((seq - 1) % 6) + 1,
    isLegal: true,
    runsBatter: 1,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    striker: 'Rohit Sharma',
    nonStriker: 'Yashasvi Jaiswal',
    bowler: 'Mitchell Starc',
    commentary: `Ball ${seq}`,
    createdAt: new Date(),
  };
}

function createInMemoryBallService(initialMatch: Match, initialBalls: Ball[] = []) {
  const store: Ball[] = initialBalls.slice();
  let matchState: Match = { ...initialMatch };
  let nextId = initialBalls.length + 1;

  const repo: BallRepository = {
    async listMatches() {
      return [{ ...matchState }];
    },
    async getMatchById(matchId) {
      return matchId === matchState.id ? { ...matchState } : null;
    },
    async updateMatchCycle(matchId, cycleId) {
      if (matchId === matchState.id) {
        matchState = { ...matchState, cycleId };
      }
    },
    async insertNextBall(matchId: string, input: RecordBallInput): Promise<Ball> {
      const maxSeq = store
        .filter((b) => b.matchId === matchId)
        .reduce((max, b) => Math.max(max, b.seq), 0);
      const ball: Ball = {
        id: nextId++,
        matchId,
        cycleId: input.cycleId,
        seq: maxSeq + 1,
        innings: input.innings,
        overNum: input.overNum,
        legalBallInOver: input.legalBallInOver,
        isLegal: input.isLegal,
        runsBatter: input.runsBatter,
        runsExtras: input.runsExtras,
        extraType: input.extraType,
        isWicket: input.isWicket,
        wicketType: input.wicketType,
        striker: input.striker,
        nonStriker: input.nonStriker,
        bowler: input.bowler,
        commentary: input.commentary ?? null,
        createdAt: new Date(),
      };
      store.push(ball);
      return ball;
    },
    async getBallsSince(matchId, sinceSeq) {
      return store
        .filter((b) => b.matchId === matchId && b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);
    },
    async getBallsForCycle(matchId, cycleId) {
      return store
        .filter((b) => b.matchId === matchId && b.cycleId === cycleId)
        .sort((a, b) => a.seq - b.seq);
    },
  };

  const cache: BallCache = {
    async append() {},
    async getSince() {
      return null;
    },
  };

  return {
    ballService: createBallService(repo, cache),
    store,
  };
}

function createInMemoryPubSub(): RedisPubSubAdapter & {
  published: Array<{ channel: string; message: string }>;
  subscribedPatterns: string[];
} {
  let handler: ((channel: string, message: string) => void) | null = null;
  let ready = false;
  const published: Array<{ channel: string; message: string }> = [];
  const subscribedPatterns: string[] = [];

  return {
    published,
    subscribedPatterns,
    async connect() {
      ready = true;
      return true;
    },
    isReady() {
      return ready;
    },
    async publish(channel, message) {
      published.push({ channel, message });
      if (handler) {
        // Simulate async Redis Pub/Sub broadcast across instances.
        queueMicrotask(() => handler?.(channel, message));
      }
    },
    async subscribe(pattern, onMessage) {
      subscribedPatterns.push(pattern);
      handler = onMessage;
    },
    async close() {
      ready = false;
      handler = null;
    },
  };
}

async function listenHttp(server: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return addr.port;
}

describe('ws hub (M3 + G1)', () => {
  const servers: HttpServer[] = [];
  const hubs: WsHub[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }
    for (const hub of hubs.splice(0)) {
      await hub.close();
    }
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  const demoMatch: Match = {
    id: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    oversLimit: 5,
    cycleId: 1,
    status: 'live',
    createdAt: new Date(),
  };

  it('rejects missing matchId, invalid since, and unknown matchId with close code 1008', async () => {
    const server = createServer();
    servers.push(server);
    const { ballService } = createInMemoryBallService(demoMatch);
    const pubSub = createInMemoryPubSub();
    const hub = await createWsHub({
      server,
      ballService,
      pubSub,
      subscribeToBallEvents: false,
    });
    hubs.push(hub);

    const port = await listenHttp(server);

    const expectClose1008 = async (query: string) => {
      const code = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`);
        sockets.push(ws);
        ws.once('close', (closeCode) => resolve(closeCode));
        ws.once('error', reject);
      });
      expect(code).toBe(1008);
    };

    await expectClose1008('');
    await expectClose1008('?matchId=%20%20');
    await expectClose1008('?matchId=demo&since=-1');
    await expectClose1008('?matchId=demo&since=abc');
    await expectClose1008('?matchId=nonexistent&since=0');
  });

  it('buffers live events during replay and drains with zero drops and zero duplicates', async () => {
    const server = createServer();
    servers.push(server);

    const replayDeferred = createDeferred<Ball[]>();
    const { ballService, store } = createInMemoryBallService(demoMatch, [
      makeBall(1),
      makeBall(2),
    ]);

    const slowBallService = {
      ...ballService,
      getBallsSince: async () => replayDeferred.promise,
    };

    const pubSub = createInMemoryPubSub();
    const hub = await createWsHub({
      server,
      ballService: slowBallService,
      pubSub,
      subscribeToBallEvents: false,
    });
    hubs.push(hub);

    const port = await listenHttp(server);
    const received: Array<{ type: string; seq?: number; data?: unknown }> = [];

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    sockets.push(ws);

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString()) as { type: string; seq?: number; data?: unknown });
    });

    // Wait a tick for handleConnection to register the client in REPLAYING state.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(hub.getRoomSize('demo')).toBe(1);

    // Emit overlapping ball seq=2, plus new balls seq=3 and seq=4 and a chat event while REPLAYING.
    const b2 = makeBall(2);
    const b3 = makeBall(3);
    const b4 = makeBall(4);
    store.push(b3, b4);

    await hub.publishBall(b2);
    await hub.publishBall(b4);
    await hub.publishBall(b3);
    await hub.publishChat('demo', { text: 'What a shot!' });

    // Wait for Redis microtask delivery into liveBuffer.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(received).toHaveLength(0);

    // Complete replay returning balls 1 and 2.
    replayDeferred.resolve([makeBall(1), makeBall(2)]);

    await new Promise((resolve) => setTimeout(resolve, 40));

    const ballFrames = received.filter((e) => e.type === 'ball');
    const chatFrames = received.filter((e) => e.type === 'chat');

    expect(ballFrames.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(chatFrames).toHaveLength(1);
    expect(chatFrames[0]?.data).toEqual({ text: 'What a shot!' });
  });

  it('publishes to Redis channel krikbuzz:match:* and fans out strictly increasing seq frames', async () => {
    const server = createServer();
    servers.push(server);

    const { ballService } = createInMemoryBallService(demoMatch);
    const pubSub = createInMemoryPubSub();
    const hub = await createWsHub({
      server,
      ballService,
      pubSub,
      subscribeToBallEvents: true,
    });
    hubs.push(hub);

    expect(pubSub.subscribedPatterns).toContain(REDIS_CHANNEL_PATTERN);

    const port = await listenHttp(server);

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    sockets.push(ws1, ws2);

    const frames1: Array<{ type: string; seq: number; scorecard: { totalRuns: number } }> = [];
    const frames2: Array<{ type: string; seq: number; scorecard: { totalRuns: number } }> = [];

    ws1.on('message', (raw) => {
      frames1.push(
        JSON.parse(raw.toString()) as {
          type: string;
          seq: number;
          scorecard: { totalRuns: number };
        },
      );
    });
    ws2.on('message', (raw) => {
      frames2.push(
        JSON.parse(raw.toString()) as {
          type: string;
          seq: number;
          scorecard: { totalRuns: number };
        },
      );
    });

    await Promise.all([
      new Promise<void>((res, rej) => {
        ws1.once('open', () => res());
        ws1.once('error', rej);
      }),
      new Promise<void>((res, rej) => {
        ws2.once('open', () => res());
        ws2.once('error', rej);
      }),
    ]);

    await new Promise((resolve) => setTimeout(resolve, 25));

    await ballService.recordBall('demo', {
      cycleId: 1,
      innings: 1,
      overNum: 1,
      legalBallInOver: 1,
      isLegal: true,
      runsBatter: 4,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      striker: 'Rohit Sharma',
      nonStriker: 'Yashasvi Jaiswal',
      bowler: 'Mitchell Starc',
    });

    await ballService.recordBall('demo', {
      cycleId: 1,
      innings: 1,
      overNum: 1,
      legalBallInOver: 2,
      isLegal: true,
      runsBatter: 6,
      runsExtras: 0,
      extraType: 'none',
      isWicket: false,
      wicketType: null,
      striker: 'Rohit Sharma',
      nonStriker: 'Yashasvi Jaiswal',
      bowler: 'Mitchell Starc',
    });

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(
      pubSub.published.some((p) => p.channel === `${REDIS_CHANNEL_PREFIX}demo`),
    ).toBe(true);

    expect(frames1.map((f) => ({ type: f.type, seq: f.seq }))).toEqual([
      { type: 'ball', seq: 1 },
      { type: 'ball', seq: 2 },
    ]);
    expect(frames2.map((f) => ({ type: f.type, seq: f.seq }))).toEqual([
      { type: 'ball', seq: 1 },
      { type: 'ball', seq: 2 },
    ]);
    expect(frames1[1]?.scorecard.totalRuns).toBe(10);
  });
});
