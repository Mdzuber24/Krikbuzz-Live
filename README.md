# Krikbuzz Live

Real-time live cricket match centre featuring sub-1s raw WebSocket fan-out, zero-drop reconnect replay, over predictions with live leaderboard, rate-limited & AI-moderated fan chat, non-blocking Gemini ball commentary, innings summaries, and zero-hallucination **Ask the Match** Q&A.

## Live Deployment

- **Web App (Vercel):** https://krikbuzz-live-six-inky.vercel.app
- **API Base URL (Render):** https://krikbuzz-api-d34d.onrender.com
- **Health Check:** https://krikbuzz-api-d34d.onrender.com/api/health
- **Live WebSocket Stream:** `wss://krikbuzz-api-d34d.onrender.com/ws?matchId=demo&since=0`
- **Architecture & Trade-offs:** See [`ARCHITECTURE.md`](./ARCHITECTURE.md)

> **Note:** Render's free tier spins down after 15 minutes of inactivity; the first request after an idle window may take ~30–50 seconds to cold-start before returning to sub-second live updates.

## Test Logins

| Role | Email | Password | Capabilities |
|---|---|---|---|
| **Admin (Seeded)** | `admin@krikbuzz.live` | `AdminPass123!` | All fan features + `POST /api/matches/demo/simulate` (`+1 Ball` button in header) |
| **Fan (Sign Up Any Account)** | Any email via **Sign Up** or `POST /api/auth/signup` | Min 6 chars | Predictions, fan chat, Ask the Match; server returns `403` on admin endpoints |

## Feature Status & Verification

| Requirement | Area | Status | Notes |
|---|---|---|---|
| **M1** | Auth & Server-Enforced Roles | Done | `bcryptjs` (cost 10), HS256 JWT, `fan` forced on signup, `401`/`403` admin guard |
| **M2** | Live Feed, Scorecard & Always-Live Simulator | Done | Monotonic `seq` across looping `cycle_id`, legal-ball overs, 2.5s `demo` simulator |
| **M3** | Sub-1s WebSocket Fan-Out & Reconnect Replay | Done | Raw `ws` `/ws?matchId&since`, Buffer-Then-Flush replay, zero gaps/duplicates |
| **M4** | Over Predictions & Live Leaderboard | Done | Locked on over start (`409`), 1 per fan/over (`23505` -> `409`), 10/3/0 scoring |
| **M5** | Realtime Fan Chat, Rate Limit & Moderation | Done | Redis sliding window (5 msgs / 10s -> `429`), 2-tier AI moderation (`422`) |
| **M6** | Grounded AI Commentary & Ask the Match | Done | Non-blocking Gemini commentary, deterministic Truth Snapshot Q&A (`temp: 0`) |
| **M7** | Mobile-First UI & Accessibility | Done | 360px–desktop layout, bottom tabs, `aria-live`, loading/empty/error states |
| **G1** | Multi-Instance WS Scaling (Redis Pub/Sub) | Done | `krikbuzz:match:*` Pub/Sub with `INSTANCE_ID` self-echo deduplication |
| **G2** | AI Innings Summary (3 Highlights) | Done | Fire-and-forget 3-highlight summary broadcast on innings completion |
| **Bonus** | Wicket Push Alerts | Done | Browser Notification API toggle on sticky scoreboard |
| **Bonus** | Offline PWA Scorecard | Done | Service Worker (`sw.js`) + `localStorage` snapshot cache & reconnect replay |
| **Bonus** | Voice "Ask the Match" | Done | Web Speech API (`SpeechRecognition`) + optional `speechSynthesis` playback |

**Verified Metrics:**
- **Tests:** 31/31 passing across 9 Vitest suites (`npm test`) + strict TypeScript (`npm run typecheck`)
- **50-Client Live Load Test (Neon + Upstash):** WS fan-out **p50 = 2ms, p95 = 5ms, max = 7ms** · End-to-end DB-to-client **p50 = 371ms, p95 = 377ms, max = 378ms** (down from 4,608ms p95 before singleflight replay cache + local-first fan-out) · 10-client 8s disconnect/reconnect: **0 missing seqs, 0 duplicates**

## Quickstart

```bash
# 1. Start PostgreSQL 16 and Redis 7 (or set Neon + Upstash URLs in .env)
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

### Environment Variables (`.env.example`)

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL 16 connection string (local Docker or Neon `?sslmode=require`) |
| `REDIS_URL` | Yes | Redis 7 URL (`redis://...` local or Upstash TLS `rediss://...`) |
| `UPSTASH_REDIS_REST_URL` | Optional | Upstash REST endpoint (if using `@upstash/redis`) |
| `UPSTASH_REDIS_REST_TOKEN` | Optional | Upstash REST token |
| `JWT_SECRET` | Yes | Secret key used to sign HS256 auth tokens |
| `GEMINI_API_KEY` | Yes | Google AI Studio key for commentary, moderation, summaries, and Ask the Match |
| `PORT` | Optional | API HTTP/WS port (defaults to `4000`; injected automatically on Render) |
| `CORS_ORIGIN` | Prod | Allowed frontend origin(s), comma-separated (defaults to `*` in dev) |
| `ADMIN_EMAIL` | Yes | Seeded admin login email (`admin@krikbuzz.live`) |
| `ADMIN_PASSWORD` | Yes | Seeded admin login password (`AdminPass123!`) |
| `VITE_API_URL` | Web | Backend base URL for `apps/web` (automatically upgrades `https://` -> `wss://`) |

### Verification Commands

```bash
npm run typecheck    # Strict TypeScript checks across apps/api and apps/web
npm test             # Full Vitest unit + contract integration suite (31 tests)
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
|  - Voice Ask + Alerts |                             |  - Singleflight RAM cache  |
+-----------------------+                             +----+----------+---------+--+
                                                           |          |         |
                             Pub/Sub krikbuzz:match:*      |          |         |
                             Sorted-set ball cache (500)   |          |         | Fire-and-forget
                             Sliding-window chat RL        |          |         | (never blocks WS)
                             Ask Q&A 60s cache             v          v         v
                                                     +---------+ +----------+ +--------------+
                                                     | Redis 7 | | Postgres | |  Gemini AI   |
                                                     | Upstash | |  Neon 16 | | @google/genai|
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
When a client opens `/ws?matchId=<id>&since=<seq>`, the hub immediately registers the socket in `rooms.get(matchId)` in state `'REPLAYING'` **before** awaiting `ballService.getBallsSince(matchId, since)`. Any live deliveries or chat/leaderboard events published while replay is in flight are queued into `client.liveBuffer` instead of written to the socket. After the cache/DB replay finishes sending missed balls in ascending `seq` order, the hub drains `liveBuffer`, sending **only** ball frames with `seq > lastSentSeq` (eliminating overlap duplicates) plus any buffered non-ball events, and switches the client to `'LIVE'`. This guarantees zero dropped balls, zero duplicates, and strictly ascending order under reconnect churn.

### 2. Deterministic Truth Snapshot Grounding
`aiService.askMatch()` never asks the LLM to recall cricket facts or do mental math. Every question first computes a complete deterministic **Match Truth Snapshot JSON** directly from persisted ball rows via `cricketEngine.computeScorecard` (per-innings scores, full batting and bowling tables, top scorer, highest wicket-taker, over totals, fall of wickets, and last 6 deliveries). Gemini is invoked at `temperature: 0` with a strict refusal instruction to reply `'I cannot answer that from the current match data.'` for anything unverifiable from the snapshot (weather, pitch conditions, career stats, future winners). Normalized answers are cached in Redis under `ask:${matchId}:${latestSeq}:${hash}` for `60s`.  ### 3. Scaling to 100,000 Concurrent Fans - **WebSocket Gateway Sharding**: Horizontally scale stateless API/WS pods behind a load balancer using Redis Pub/Sub (`krikbuzz:match:*`) with local-first fan-out and `INSTANCE_ID` self-echo deduplication so each ball is serialized once per pod. Slow clients (`bufferedAmount > 1_000_000`) are shed immediately to protect healthy connections. - **Thundering-Herd Reconnect Protection**: Serve hot reconnect replays from a singleflight-hydrated in-memory ring buffer + Redis sorted set (`match:${matchId}:balls`, latest 500 balls) rather than PostgreSQL, paired with client-side exponential backoff + random jitter on reconnect.
- **Tiered Moderation & Cached Q&A**: Filter slurs, threats, and profanity instantly with Tier 1 regexes and Redis sliding-window rate limiting (`5 msgs / 10s`) before calling Gemini, and deduplicate repeated **Ask the Match** queries per `(matchId, latestSeq, questionHash)` with a 60s Redis TTL so LLM cost stays bounded regardless of fan count.

## AI Usage Log

### Runtime AI Models (In-App)
- **`gemini-2.5-flash-lite` (via `@google/genai`)**: Asynchronous single-line ball commentary (`temperature: 0.3`, strict ball-JSON grounding, deterministic fallback) and Tier-2 chat abuse moderation (`2000ms` timeout, structured JSON `{ abusive, reason }`).
- **`gemini-2.5-flash` (via `@google/genai`)**: Zero-hallucination **Ask the Match** (`temperature: 0`, grounded exclusively in deterministic Match Truth Snapshot) and G2 3-highlight innings summaries.

### Development AI Assistance
- **Google Antigravity IDE / Gemini**: Used iteratively with workspace rules (`GEMINI.md`) for monorepo scaffolding, Drizzle schema generation, strict TypeScript refactoring, Vitest contract/unit tests, and profiling the 50-client cloud latency bottleneck.
- **Human Engineering & Verification**: Designed the architecture, enforced raw `ws` and non-blocking AI constraints, provisioned and configured Neon PostgreSQL, Upstash Redis, Render, and Vercel, verified all 31 tests and live 50-client WebSocket latency benchmarks, and audited incognito UX and secret hygiene.
