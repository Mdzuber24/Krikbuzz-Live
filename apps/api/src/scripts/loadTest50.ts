import WebSocket from 'ws';

const DEFAULT_TARGET_WS_URL = 'ws://localhost:4000/ws?matchId=demo&since=0';

function resolveTargetUrl(): URL {
  const explicitTarget = process.env.TARGET_WS_URL?.trim();
  if (explicitTarget) {
    return new URL(explicitTarget);
  }

  const base = (process.env.LOAD_TEST_WS_URL ?? 'ws://localhost:4000').replace(
    /\/+$/,
    '',
  );
  const matchId = process.env.LOAD_TEST_MATCH_ID ?? 'demo';
  return new URL(`${base}/ws?matchId=${encodeURIComponent(matchId)}&since=0`);
}

const TARGET_URL = resolveTargetUrl();
const MATCH_ID = TARGET_URL.searchParams.get('matchId') ?? 'demo';
const INITIAL_SINCE = Number(TARGET_URL.searchParams.get('since') ?? '0') || 0;
const TOTAL_CLIENTS = 50;
const DISCONNECT_COUNT = 10;
const TARGET_LIVE_DELIVERIES = 5;
const DISCONNECT_DURATION_MS = 8000;
const REPLAY_IDLE_SETTLE_MS = 1000;
const LATENCY_THRESHOLD_MS = 1000;

function toHttpHealthBase(wsUrl: URL): string {
  const protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
  return `${protocol}//${wsUrl.host}`;
}

async function fetchInitialMatchLastSeq(wsUrl: URL, matchId: string): Promise<number> {
  try {
    const base = toHttpHealthBase(wsUrl);
    const res = await fetch(`${base}/api/matches/${encodeURIComponent(matchId)}`);
    if (!res.ok) return 0;
    const body = (await res.json()) as { scorecard?: { lastSeq?: number } };
    return typeof body.scorecard?.lastSeq === 'number'
      ? body.scorecard.lastSeq
      : 0;
  } catch {
    return 0;
  }
}

function buildClientWsUrl(since: number): string {
  const url = new URL(TARGET_URL.toString());
  url.searchParams.set('matchId', MATCH_ID);
  url.searchParams.set('since', String(since));
  return url.toString();
}

interface BallFrame {
  type: 'ball';
  seq: number;
  emittedAt?: string;
  data?: {
    seq?: number;
    createdAt?: string;
  };
}

interface LatencyStats {
  min: number;
  avg: number;
  p50: number;
  p95: number;
  max: number;
  count: number;
}

interface ClientTracker {
  id: number;
  ws: WebSocket | null;
  allSeqs: number[];
  fanOutLatenciesMs: number[];
  e2eLatenciesMs: number[];
  lastSeq: number;
  disconnected: boolean;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

function summarizeLatencies(samples: readonly number[]): LatencyStats {
  const sorted = samples.slice().sort((a, b) => a - b);
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const avg =
    sorted.length === 0
      ? 0
      : Number(
          (sorted.reduce((sum, n) => sum + n, 0) / sorted.length).toFixed(2),
        );
  return { min, avg, p50, p95, max, count: sorted.length };
}

function formatStats(label: string, stats: LatencyStats): string {
  return `[load-test] ${label} (${stats.count} samples): min=${stats.min}ms avg=${stats.avg}ms p50=${stats.p50}ms p95=${stats.p95}ms max=${stats.max}ms`;
}

function assertStrictlyIncreasingNoDuplicates(
  seqs: readonly number[],
  label: string,
): void {
  const seen = new Set<number>();
  for (let i = 0; i < seqs.length; i += 1) {
    const seq = seqs[i]!;
    if (seen.has(seq)) {
      throw new Error(`[${label}] Duplicate seq detected: ${seq}`);
    }
    seen.add(seq);
    if (i > 0) {
      const prev = seqs[i - 1]!;
      if (seq !== prev + 1) {
        throw new Error(
          `[${label}] Non-contiguous or out-of-order seq: ${prev} -> ${seq}`,
        );
      }
    }
  }
}

function openClientSocket(
  tracker: ClientTracker,
  since: number,
  onBall: (tracker: ClientTracker, frame: BallFrame, receivedAtMs: number) => void,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const url = buildClientWsUrl(since);
    const ws = new WebSocket(url);
    tracker.ws = ws;

    const timeout = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Client ${tracker.id} timed out connecting to ${url}`));
    }, 10_000);

    ws.once('open', () => {
      clearTimeout(timeout);
      resolve(ws);
    });

    ws.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    ws.on('message', (raw) => {
      const receivedAtMs = Date.now();
      let frame: BallFrame | { type?: string };
      try {
        frame = JSON.parse(raw.toString()) as BallFrame | { type?: string };
      } catch {
        return;
      }
      if (
        frame.type !== 'ball' ||
        !('seq' in frame) ||
        typeof frame.seq !== 'number'
      ) {
        return;
      }

      tracker.allSeqs.push(frame.seq);
      tracker.lastSeq = Math.max(tracker.lastSeq, frame.seq);
      onBall(tracker, frame, receivedAtMs);
    });
  });
}

async function run(): Promise<void> {
  console.log(
    `[load-test] Opening ${TOTAL_CLIENTS} concurrent WebSocket clients -> ${buildClientWsUrl(INITIAL_SINCE)} (default: ${DEFAULT_TARGET_WS_URL})`,
  );

  const trackers: ClientTracker[] = Array.from(
    { length: TOTAL_CLIENTS },
    (_, i) => ({
      id: i + 1,
      ws: null,
      allSeqs: [],
      fanOutLatenciesMs: [],
      e2eLatenciesMs: [],
      lastSeq: 0,
      disconnected: false,
    }),
  );

  let baselineSeq: number | null = await fetchInitialMatchLastSeq(
    TARGET_URL,
    MATCH_ID,
  );
  let lastReplayBallAt = Date.now();
  let resolvePhase1!: () => void;
  const phase1Done = new Promise<void>((res) => {
    resolvePhase1 = res;
  });

  // Track whether baselineSeq is locked after initial replay completes on all 50 sockets.
  let measuringLive = false;

  const checkPhase1 = () => {
    if (!measuringLive || baselineSeq === null) return;
    const allReady = trackers.every(
      (t) => t.e2eLatenciesMs.length >= TARGET_LIVE_DELIVERIES,
    );
    if (allReady) resolvePhase1();
  };

  const onPhase1Ball = (
    tracker: ClientTracker,
    frame: BallFrame,
    receivedAtMs: number,
  ) => {
    if (!measuringLive) {
      lastReplayBallAt = receivedAtMs;
      return;
    }

    if (baselineSeq === null || frame.seq <= baselineSeq) {
      return;
    }

    if (tracker.e2eLatenciesMs.length < TARGET_LIVE_DELIVERIES) {
      const emittedAtMs =
        typeof frame.emittedAt === 'string'
          ? Date.parse(frame.emittedAt)
          : Number.NaN;
      if (Number.isFinite(emittedAtMs)) {
        tracker.fanOutLatenciesMs.push(Math.max(0, receivedAtMs - emittedAtMs));
      }

      const createdAtMs =
        typeof frame.data?.createdAt === 'string'
          ? Date.parse(frame.data.createdAt)
          : Number.NaN;
      if (Number.isFinite(createdAtMs)) {
        tracker.e2eLatenciesMs.push(Math.max(0, receivedAtMs - createdAtMs));
      }
    }

    checkPhase1();
  };

  await Promise.all(
    trackers.map((tracker) =>
      openClientSocket(tracker, INITIAL_SINCE, onPhase1Ball),
    ),
  );

  // Wait until all 50 sockets reach at least initial REST lastSeq and replay goes quiet.
  const minRequiredSeq = baselineSeq;
  const settleDeadline = Date.now() + 10_000;
  while (Date.now() < settleDeadline) {
    const allCaughtUp = trackers.every((t) => t.lastSeq >= minRequiredSeq);
    const quietLongEnough = Date.now() - lastReplayBallAt >= REPLAY_IDLE_SETTLE_MS;
    if (allCaughtUp && quietLongEnough) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  baselineSeq = Math.max(
    minRequiredSeq,
    trackers.reduce((max, t) => Math.max(max, t.lastSeq), 0),
  );
  measuringLive = true;

  console.log(
    `[load-test] All ${TOTAL_CLIENTS} clients settled (baselineSeq=${baselineSeq}). Measuring next ${TARGET_LIVE_DELIVERIES} live deliveries...`,
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `Timed out waiting for ${TARGET_LIVE_DELIVERIES} live deliveries (seq > ${baselineSeq}) on all ${TOTAL_CLIENTS} clients`,
          ),
        ),
      35_000,
    );
    phase1Done.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

  const fanOutStats = summarizeLatencies(
    trackers.flatMap((t) => t.fanOutLatenciesMs),
  );
  const e2eStats = summarizeLatencies(trackers.flatMap((t) => t.e2eLatenciesMs));

  console.log(formatStats('WS fan-out latency (emittedAt)', fanOutStats));
  console.log(formatStats('End-to-end DB-to-client latency (createdAt)', e2eStats));

  if (
    fanOutStats.count > 0 &&
    (fanOutStats.p95 >= LATENCY_THRESHOLD_MS ||
      fanOutStats.max >= LATENCY_THRESHOLD_MS)
  ) {
    throw new Error(
      `WS fan-out latency threshold breached: p95=${fanOutStats.p95}ms, max=${fanOutStats.max}ms (must be < ${LATENCY_THRESHOLD_MS}ms)`,
    );
  }

  if (
    e2eStats.p95 >= LATENCY_THRESHOLD_MS ||
    e2eStats.max >= LATENCY_THRESHOLD_MS
  ) {
    throw new Error(
      `End-to-end latency threshold breached: p95=${e2eStats.p95}ms, max=${e2eStats.max}ms (must be < ${LATENCY_THRESHOLD_MS}ms)`,
    );
  }

  // Phase 2: force-disconnect 10 clients for 8 seconds while match keeps bowling.
  const dropGroup = trackers.slice(0, DISCONNECT_COUNT);
  const stayGroup = trackers.slice(DISCONNECT_COUNT);

  const disconnectSnapshot = dropGroup.map((t) => {
    t.disconnected = true;
    t.ws?.terminate();
    t.ws = null;
    return { tracker: t, lastSeqAtDrop: t.lastSeq };
  });

  console.log(
    `[load-test] Force-disconnected ${DISCONNECT_COUNT} clients for ${DISCONNECT_DURATION_MS}ms (while ~3 live deliveries occur)...`,
  );

  await new Promise((resolve) => setTimeout(resolve, DISCONNECT_DURATION_MS));

  const targetFinalSeq =
    stayGroup.reduce((maxSeq, t) => Math.max(maxSeq, t.lastSeq), 0) + 1;

  console.log(
    `[load-test] Reconnecting ${DISCONNECT_COUNT} clients with ?matchId=${MATCH_ID}&since=<lastSeq> (waiting until seq >= ${targetFinalSeq})...`,
  );

  let resolvePhase2!: () => void;
  const phase2Done = new Promise<void>((res) => {
    resolvePhase2 = res;
  });

  const checkPhase2 = () => {
    if (dropGroup.every((t) => t.lastSeq >= targetFinalSeq)) {
      resolvePhase2();
    }
  };

  await Promise.all(
    disconnectSnapshot.map(({ tracker, lastSeqAtDrop }) =>
      openClientSocket(tracker, lastSeqAtDrop, () => {
        checkPhase2();
      }),
    ),
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `Timed out waiting for reconnected clients to reach seq ${targetFinalSeq}`,
          ),
        ),
      15_000,
    );
    phase2Done.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

  // Assert zero gaps, zero duplicates, strictly ascending order across all 50 clients.
  for (const tracker of trackers) {
    assertStrictlyIncreasingNoDuplicates(
      tracker.allSeqs,
      `client-${tracker.id}`,
    );
  }

  console.log(
    `[load-test] PASS: ${DISCONNECT_COUNT} reconnected clients recovered to seq=${targetFinalSeq} with 0 missing seqs, 0 duplicates, and strictly ascending order across all ${TOTAL_CLIENTS} clients.`,
  );

  for (const tracker of trackers) {
    tracker.ws?.close();
  }
}

run().catch((err: unknown) => {
  console.error('[load-test] FAIL:', err);
  process.exit(1);
});
