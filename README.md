# Krikbuzz Live

Real-time live cricket match centre featuring sub-1s raw WebSocket fan-out, zero-drop reconnect replay, over predictions with live leaderboard, rate-limited & AI-moderated fan chat, non-blocking Gemini ball commentary, innings summaries, and zero-hallucination **Ask the Match** Q&A.

## Quickstart

```bash
# 1. Start PostgreSQL 16 and Redis 7
docker compose up -d

# 2. Configure environment
cp .env.example .env

# 3. Install workspace dependencies
npm install

# 4. Push Drizzle schema and seed demo match + admin user
npm run db:push && npm run db:seed

# 5. Start API (port 4000) and Web app (port 5173)
npm run dev
```

### Verification Commands

```bash
npm run typecheck    # Strict TypeScript checks across apps/api and apps/web
npm test             # Full Vitest unit + contract integration suite
npm run build        # Production build for API (tsc) and Web (Vite)
npm run test:load    # 50-client concurrent WS latency + reconnect replay test
```

## Architecture

```text
+-----------------------+         REST /api/*         +----------------------------+
|  Web Client (React +  | --------------------------> |  Fastify API + Raw WS Hub  |
|  Vite + Tailwind PWA) | <-------------------------- |  (apps/api, Node 20+ TS)   |
|  - Offline snapshot   |    WS /ws?matchId&since     |  - routes/ -> services/    |
|  - Backoff + jitter   |    ("type":"ball", seq++)   |  - Pure cricketEngine      |
|  - Voice Ask + Alerts |                             |  - 25s ping/pong heartbeat |
+-----------------------+                             +----+----------+---------+--+
                                                           |          |         |
                             Pub/Sub krikbuzz:match:*      |          |         |
                             Sorted-set ball cache (500)   |          |         | Fire-and-forget
                             Sliding-window chat RL        |          |         | (never blocks WS)
                             Ask Q&A 60s cache             v          v         v
                                                     +---------+ +----------+ +--------------+
                                                     | Redis 7 | | Postgres | |  Gemini AI   |
                                                     |  :6379  | | 16 :5432 | | @google/genai|
                                                     +---------+ +----------+ +--------------+
```

## API & WebSocket Contract

| Method / Protocol | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | `200 { "status": "ok" }` |
| `POST` | `/api/auth/signup` | `201 { token, user }` (always assigns `role: "fan"`) |
| `POST` | `/api/auth/login` | `200 { token, user }` (`401` on mismatch) |
| `GET` | `/api/auth/me` | Protected (`Bearer`), returns current user |
| `GET` | `/api/matches` | Match list with live scorecard summaries |
| `GET` | `/api/matches/:id` | Match metadata + full computed scorecard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Strictly ascending balls with `seq > since` |
| `POST` | `/api/matches/:id/simulate` | Admin only (`401`/`403` enforced), emits 1 ball |
| `POST` | `/api/matches/:id/predictions` | `201` (`409` if over started, innings ended, or duplicate) |
| `GET` | `/api/matches/:id/leaderboard` | Ranked fan prediction leaderboard |
| `GET` | `/api/matches/:id/chat?limit=50` | Recent moderated chat history |
| `POST` | `/api/matches/:id/chat` | `201` (`429` if >5 msgs/10s, `422` if abusive) |
| `POST` | `/api/matches/:id/ask` | `200 { answer }` grounded strictly in Match Truth Snapshot |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Raw WebSocket JSON stream (`type: "ball"`, monotonic `seq`) |

## Walkthrough Notes

### 1. Buffer-Then-Flush Reconnect Replay
When a client opens `/ws?matchId=<id>&since=<seq>`, the hub immediately registers the socket in `rooms.get(matchId)` in state `'REPLAYING'` **before** awaiting `ballService.getBallsSince(matchId, since)`. Any live deliveries or chat/leaderboard events published while replay is in flight are queued into `client.liveBuffer` instead of written to the socket. After the DB/Redis replay finishes sending missed balls in ascending `seq` order, the hub drains `liveBuffer`, sending **only** ball frames with `seq > lastSentSeq` (eliminating overlap duplicates) plus any buffered non-ball events, and switches the client to `'LIVE'`. This guarantees zero dropped balls, zero duplicates, and strictly ascending order under reconnect churn.

### 2. Deterministic Truth Snapshot Grounding
`aiService.askMatch()` never asks the LLM to recall cricket facts or do mental math. Every question first computes a complete deterministic **Match Truth Snapshot JSON** directly from persisted ball rows via `cricketEngine.computeScorecard` (per-innings scores, full batting and bowling tables, top scorer, highest wicket-taker, over totals, fall of wickets, and last 6 deliveries). Gemini is invoked at `temperature: 0` with a strict refusal instruction to reply `'I cannot answer that from the current match data.'` for anything unverifiable from the snapshot (weather, pitch conditions, career stats, future winners). Normalized answers are cached in Redis under `ask:${matchId}:${latestSeq}:${hash}` for `60s`.

### 3. Scaling to 100,000 Concurrent Fans
- **WebSocket Gateway Sharding**: Horizontally scale stateless API/WS pods behind a load balancer using Redis Pub/Sub (`krikbuzz:match:*`) so each ball is published once and fanned out across every pod's local room map with a single `JSON.stringify(event)` per pod. Slow clients (`bufferedAmount > 1_000_000`) are shed immediately to protect healthy connections.
- **Thundering-Herd Reconnect Protection**: Serve hot reconnect replays from the Redis sorted-set ring buffer (`match:${matchId}:balls`, latest 500 balls) rather than PostgreSQL, paired with client-side exponential backoff + random jitter on reconnect.
- **Tiered Moderation & Cached Q&A**: Filter slurs, threats, and profanity instantly with Tier 1 regexes and Redis sliding-window rate limiting (`5 msgs / 10s`) before calling Gemini, and deduplicate repeated **Ask the Match** queries per `(matchId, latestSeq, questionHash)` with a 60s Redis TTL so LLM cost stays bounded regardless of fan count.
