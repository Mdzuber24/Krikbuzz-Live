import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { Ball, Match } from '../db/schema.js';
import {
  createBallService,
  type BallCache,
  type BallRepository,
  type RecordBallInput,
} from '../services/ballService.js';
import {
  createWsHub,
  type RedisPubSubAdapter,
  type WsHub,
} from '../ws/hub.js';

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
    runsBatter: 2,
    runsExtras: 0,
    extraType: 'none',
    isWicket: false,
    wicketType: null,
    striker: 'Rohit Sharma',
    nonStriker: 'Yashasvi Jaiswal',
    bowler: 'Mitchell Starc',
    commentary: null,
    createdAt: new Date(),
  };
}

function createSharedPubSubBus() {
  const listeners = new Set<(channel: string, message: string) => void>();

  const makeAdapter = (): RedisPubSubAdapter => {
    let myHandler: ((channel: string, message: string) => void) | null = null;
    let ready = false;

    return {
      async connect() {
        ready = true;
        return true;
      },
      isReady() {
        return ready;
      },
      async publish(channel, message) {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener(channel, message);
          }
        });
      },
      async subscribe(_pattern, onMessage) {
        myHandler = onMessage;
        listeners.add(onMessage);
      },
      async close() {
        ready = false;
        if (myHandler) {
          listeners.delete(myHandler);
          myHandler = null;
        }
      },
    };
  };

  return { makeAdapter };
}

async function listenHttp(server: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return (server.address() as AddressInfo).port;
}

describe('Prompt 11 latency & scaling optimizations', () => {
  const demoMatch: Match = {
    id: 'demo',
    teamA: 'India',
    teamB: 'Australia',
    oversLimit: 5,
    cycleId: 1,
    status: 'live',
    createdAt: new Date(),
  };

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

  it('deduplicates 50 concurrent cold getBallsSince calls into ONE DB hydration', async () => {
    const seededBalls = [makeBall(1), makeBall(2), makeBall(3)];

    const getMatchById = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return demoMatch;
    });
    const getBallsSince = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return seededBalls;
    });
    const getBallsForCycle = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return seededBalls;
    });

    const repo: BallRepository = {
      listMatches: async () => [demoMatch],
      getMatchById,
      updateMatchCycle: async () => {},
      insertNextBall: async (_id, input: RecordBallInput) => ({
        ...makeBall(4),
        ...input,
        createdAt: input.createdAt ?? new Date(),
      }),
      getBallsSince,
      getBallsForCycle,
    };

    const cache: BallCache = {
      append: async () => {},
      getSince: async () => null,
    };

    const svc = createBallService(repo, cache, { aiHooks: null });

    const results = await Promise.all(
      Array.from({ length: 50 }, () => svc.getBallsSince('demo', 0)),
    );

    expect(getMatchById).toHaveBeenCalledTimes(1);
    expect(getBallsSince).toHaveBeenCalledTimes(1);
    expect(getBallsForCycle).toHaveBeenCalledTimes(1);
    for (const list of results) {
      expect(list.map((b) => b.seq)).toEqual([1, 2, 3]);
    }
  });

  it('does not block recordBall on slow Redis cache append and stamps Node createdAt', async () => {
    const appendSpy = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, 250)),
    );

    const repo: BallRepository = {
      listMatches: async () => [demoMatch],
      getMatchById: async () => demoMatch,
      updateMatchCycle: async () => {},
      insertNextBall: async (matchId, input: RecordBallInput) => ({
        id: 1,
        matchId,
        cycleId: input.cycleId,
        seq: 1,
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
        createdAt: input.createdAt ?? new Date(),
      }),
      getBallsSince: async () => [],
      getBallsForCycle: async () => [],
    };

    const svc = createBallService(
      repo,
      { append: appendSpy, getSince: async () => null },
      { aiHooks: null },
    );

    const before = Date.now();
    const ball = await svc.recordBall('demo', {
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
    const elapsed = Date.now() - before;

    expect(elapsed).toBeLessThan(150);
    expect(ball.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(appendSpy).toHaveBeenCalledTimes(1);
  });

  it('performs local-first fan-out with INSTANCE_ID dedupe across two hub instances', async () => {
    const bus = createSharedPubSubBus();

    const store: Ball[] = [];
    const makeSvc = () =>
      createBallService(
        {
          listMatches: async () => [demoMatch],
          getMatchById: async () => demoMatch,
          updateMatchCycle: async () => {},
          insertNextBall: async (_id, input) => {
            const b: Ball = {
              id: store.length + 1,
              matchId: 'demo',
              cycleId: input.cycleId,
              seq: store.length + 1,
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
              commentary: null,
              createdAt: input.createdAt ?? new Date(),
            };
            store.push(b);
            return b;
          },
          getBallsSince: async () => store.slice(),
          getBallsForCycle: async () => store.slice(),
        },
        { append: async () => {}, getSince: async () => null },
        { aiHooks: null },
      );

    const serverA = createServer();
    const serverB = createServer();
    servers.push(serverA, serverB);

    const svcA = makeSvc();
    const svcB = makeSvc();

    const hubA = await createWsHub({
      server: serverA,
      ballService: svcA,
      pubSub: bus.makeAdapter(),
      instanceId: 'instance-a',
      subscribeToBallEvents: false,
    });
    const hubB = await createWsHub({
      server: serverB,
      ballService: svcB,
      pubSub: bus.makeAdapter(),
      instanceId: 'instance-b',
      subscribeToBallEvents: false,
    });
    hubs.push(hubA, hubB);

    const portA = await listenHttp(serverA);
    const portB = await listenHttp(serverB);

    const wsA = new WebSocket(`ws://127.0.0.1:${portA}/ws?matchId=demo&since=0`);
    const wsB = new WebSocket(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);
    sockets.push(wsA, wsB);

    const framesA: Array<{ type: string; seq: number; emittedAt?: string }> = [];
    const framesB: Array<{ type: string; seq: number; emittedAt?: string }> = [];
    wsA.on('message', (raw) =>
      framesA.push(JSON.parse(raw.toString()) as { type: string; seq: number; emittedAt?: string }),
    );
    wsB.on('message', (raw) =>
      framesB.push(JSON.parse(raw.toString()) as { type: string; seq: number; emittedAt?: string }),
    );

    await Promise.all([
      new Promise<void>((res, rej) => {
        wsA.once('open', () => res());
        wsA.once('error', rej);
      }),
      new Promise<void>((res, rej) => {
        wsB.once('open', () => res());
        wsB.once('error', rej);
      }),
    ]);

    await new Promise((r) => setTimeout(r, 30));

    const b1 = await svcA.recordBall('demo', {
      cycleId: 1,
      innings: 1,
      overNum: 1,
      legalBallInOver: 1,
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

    await hubA.publishBall(b1);
    await new Promise((r) => setTimeout(r, 50));

    // Instance A received seq=1 ONCE (self-echo ignored), with emittedAt stamped.
    expect(framesA.map((f) => f.seq)).toEqual([1]);
    expect(typeof framesA[0]?.emittedAt).toBe('string');

    // Instance B received seq=1 ONCE via Redis Pub/Sub cross-instance broadcast.
    expect(framesB.map((f) => f.seq)).toEqual([1]);
    expect(typeof framesB[0]?.emittedAt).toBe('string');
  });
});
