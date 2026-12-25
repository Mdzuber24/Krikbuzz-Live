import { buildApp } from './app.js';
import { env } from './config/env.js';
import { closeDb } from './db/index.js';
import { closeRedis } from './db/redis.js';
import { seedDatabase } from './db/seed.js';
import { attachPredictionScorer } from './services/predictionService.js';
import {
  DEMO_MATCH_ID,
  SIMULATOR_INTERVAL_MS,
  startDemoSimulator,
  stopDemoSimulator,
} from './services/simulator.js';
import { createWsHub, type WsHub } from './ws/hub.js';

async function start(): Promise<void> {
  const app = await buildApp();
  let wsHub: WsHub | null = null;
  let detachPredictionScorer: (() => void) | null = null;

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`Received ${signal}, shutting down...`);
    stopDemoSimulator();
    if (detachPredictionScorer) {
      detachPredictionScorer();
      detachPredictionScorer = null;
    }
    if (wsHub) {
      await wsHub.close();
      wsHub = null;
    }
    await app.close();
    await closeRedis();
    await closeDb();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    try {
      await seedDatabase();
    } catch (seedErr: unknown) {
      app.log.warn(
        { err: seedErr },
        'Auto-seed skipped because database is currently unreachable',
      );
    }

    wsHub = await createWsHub({ server: app.server });
    detachPredictionScorer = attachPredictionScorer();
    await app.listen({ port: env.PORT, host: '0.0.0.0' });
    app.log.info(`Krikbuzz Live API listening on http://localhost:${env.PORT}`);
    app.log.info(`WebSocket hub listening on ws://localhost:${env.PORT}/ws`);
    startDemoSimulator(SIMULATOR_INTERVAL_MS);
    app.log.info(
      `Demo simulator started for match "${DEMO_MATCH_ID}" (${SIMULATOR_INTERVAL_MS}ms interval)`,
    );
  } catch (err: unknown) {
    app.log.error(err);
    stopDemoSimulator();
    if (detachPredictionScorer) {
      detachPredictionScorer();
    }
    if (wsHub) {
      await wsHub.close();
    }
    await closeRedis();
    await closeDb();
    process.exit(1);
  }
}

void start();
