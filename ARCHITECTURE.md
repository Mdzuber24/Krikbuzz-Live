# Krikbuzz Live — Architecture & Engineering Trade-offs

## 1. System Architecture Diagram

```text
+----------------------------------+
|   Mobile-First Web PWA Client    |
|  (apps/web - React/Vite/Vercel)  |
|  - Sticky Scoreboard + Tabs      |
|  - Exponential Backoff + Jitter  |
|  - Service Worker + Offline Cache|
|  - Voice Ask + Wicket Alerts     |
+--------+-----------------+-------+
         |                 |
   REST /api/*       Raw WS /ws?matchId&since
   (HTTPS + JWT)     (WSS JSON: type="ball", seq++)
         |                 |
         v                 v
+-------------------------------------------------------------------+
|               Fastify API + Raw `ws` Hub (apps/api)               |
|                     Deployed on Render (Node 20)                  |
|                                                                   |
|  routes/ -> services/ -> db/                                      |
|  - Auth & RBAC (bcryptjs + HS256 JWT, server-enforced roles)      |
|  - Pure Cricket Engine (legal-ball overs, CRR, batting/bowling)   |
|  - Demo Ball Simulator (2.5s cadence, infinite cycle looping)     |
|  - Singleflight In-Memory Ring Buffer (last 500 balls/match)      |
|  - Buffer-Then-Flush WS Reconnect State Machine (REPLAY -> LIVE)  |
|  - Local-First Fan-Out + INSTANCE_ID Pub/Sub Echo Deduplication   |
+-----------+-----------------------+-----------------------+-------+
            |                       |                       |
   Pub/Sub krikbuzz:match:*   Transactional writes    Fire-and-forget AI
   Sorted-set ball cache      UNIQUE constraints      (never blocks WS)
   Sliding-window chat RL     Scorecard source        Temp 0 Truth Q&A
   Ask Q&A 60s cache          of truth                Tier-2 Moderation
            |                       |                       |
            v                       v                       v
  +-------------------+   +-------------------+   +-------------------+
  |  Upstash Redis 7  |   | Neon PostgreSQL 16|   |    Gemini AI      |
  | (rediss:// TLS)   |   |  (Drizzle ORM)    |   |  (@google/genai)  |
  +-------------------+   +-------------------+   +-------------------+
```

## 2. Data Model (PostgreSQL + Drizzle ORM)

Data integrity is enforced at the database layer so concurrent requests cannot break sequence ordering or double-score predictions.

| Table | Primary Key | Key Columns | Constraints & Indexes |
|---|---|---|---|
| `users` | `id` (UUID) | `email`, `password_hash`, `name`, `role` (`fan` \| `admin`), `created_at` | `UNIQUE(email)` — signup always forces `role = 'fan'` |
| `matches` | `id` (TEXT, e.g. `demo`) | `team_a`, `team_b`, `overs_limit`, `cycle_id`, `status`, `created_at` | `cycle_id` increments when `demo` loops so scorecards reset cleanly |
| `balls` | `id` (BIGSERIAL) | `match_id`, `cycle_id`, `seq`, `innings`, `over_num`, `legal_ball_in_over`, `is_legal`, `runs_batter`, `runs_extras`, `extra_type`, `is_wicket`, `wicket_type`, `striker`, `non_striker`, `bowler`, `commentary`, `created_at` | `UNIQUE(match_id, seq)` + B-tree index `(match_id, seq ASC)` |
| `predictions` | `id` (UUID) | `match_id`, `cycle_id`, `user_id`, `innings`, `over_num`, `bucket` (`0-5` \| `6-10` \| `11+`), `points_awarded`, `created_at` | `UNIQUE(match_id, cycle_id, user_id, innings, over_num)` |
| `chat_messages` | `id` (BIGSERIAL) | `match_id`, `user_id`, `text`, `created_at` | Only persisted after passing rate limit (`429`) and moderation (`422`) |

### Key Data-Modeling Decisions
- **Monotonic `seq` Across Infinite Match Loops:** Every delivery locks the `matches` row inside a transaction (`FOR UPDATE`) and allocates `seq = COALESCE(MAX(seq), 0) + 1` per `match_id`. When the `demo` match finishes innings 2, `matches.cycle_id` increments to start a fresh scorecard without ever resetting `seq`. Live scorecards filter by `cycle_id = current_cycle_id`, while `since=<seq>` replay remains strictly increasing forever.
- **Exact Cricket Accounting:** Wides and no-balls set `is_legal = false` so they never increment `overs` (`Math.floor(legalBalls / 6).${legalBalls % 6}`). Run rate guards against divide-by-zero (`0` when `legalBalls === 0`). Byes/leg-byes are excluded from bowler runs conceded, and run-outs are excluded from bowler wickets.

## 3. Core Trade-offs & Design Decisions

### A. Raw `ws` Over Socket.IO
- **Decision:** Built the WebSocket hub directly on Node's raw `ws` library at `/ws?matchId=<id>&since=<seq>`.
- **Trade-off:** Requires implementing rooms, heartbeats (25s ping/pong), and client reconnect backoff manually, but guarantees strict compatibility with standard WebSocket contract test clients and lets the server serialize each delivery frame once (`JSON.stringify`) before fanning out to all sockets.

### B. Buffer-Then-Flush Zero-Drop Reconnect Replay
- **Problem:** A naive handler (`query DB -> subscribe to live`) drops or reorders deliveries emitted while the replay query is in flight.
- **Solution:** Every connecting client is registered in `rooms.get(matchId)` in state `REPLAYING` **before** awaiting `getBallsSince(matchId, since)`. Any live event broadcast during replay appends to `client.liveBuffer`. Once missed balls finish streaming in ascending order, the hub drains `liveBuffer` sending only deliveries where `seq > lastSentSeq` (eliminating overlap duplicates) plus non-ball events, then flips the socket to `LIVE`. On the client, balls are stored in a `Map<seq, Ball>` for idempotent rendering.

### C. Eliminating Cloud Fan-Out Latency (Before vs. After)
During live testing against remote Neon PostgreSQL and Upstash Redis, an initial 50-client load test exposed two real-world bottlenecks: a 50-client simultaneous `?since=0` DB connection-pool stampede and an extra Redis Pub/Sub round-trip before local fan-out.
- **Optimizations Applied:**
  1. **Singleflight In-Memory Ring Buffer:** Hydrates the last 500 balls per match via one shared in-flight Promise (50 simultaneous cold connects trigger 1 DB query instead of 50) and serves hot replays from RAM.
  2. **Local-First Fan-Out + `INSTANCE_ID` Deduplication:** The originating pod fans out locally immediately (0ms hop) and publishes `{ originInstanceId, event }` asynchronously to Redis (`krikbuzz:match:*`) for G1 horizontal peers, ignoring its own echoes.
  3. **Fire-and-Forget Cache & Node Timestamps:** Redis `ZADD` runs asynchronously after commit, and Node timestamps `createdAt` + `emittedAt` cleanly.
- **Measured 50-Client Live Benchmark (250 samples):**
  - Before: End-to-end **p95 = 4,608ms**, **max = 5,195ms** (FAIL)
  - After: WS fan-out **p50 = 2ms, p95 = 5ms, max = 7ms** · End-to-end DB-to-client **p50 = 371ms, p95 = 377ms, max = 378ms** (PASS, 0 reconnect gaps)

### D. Grounded, Non-Blocking AI Guardrails
- **Non-Blocking Commentary (`gemini-2.5-flash-lite`):** Commentary and G2 innings summaries run fire-and-forget (`void ...`) *after* persistence and live ball fan-out, patching the ball in place via `{"type": "commentary", "seq": N}` so LLM latency never stalls live scores.
- **Zero-Hallucination Q&A (`gemini-2.5-flash`, `temperature: 0`):** Instead of feeding raw ball logs for the LLM to sum, `cricketEngine.computeScorecard()` precomputes a complete **Match Truth Snapshot JSON** (scores, full batting/bowling tables, top scorer, top wicket-taker, over totals, fall of wickets). The model is instructed to cite only snapshot fields and reply `'I cannot answer that from the current match data.'` for unverifiable queries (weather, pitch, career stats, future winners). Answers are cached in Redis under `ask:${matchId}:${latestSeq}:${hash}` for 60s.  ### E. What Breaks First at 100,000 Concurrent Fans (and Mitigations) 1. **Single-Node OS FD Limits & Event-Loop Fan-Out (Breaks First):** Default Linux file-descriptor limits reject new TCP connections and one Node event loop saturates writing 100k frames inside 1 second. *Mitigation:* Horizontally scale stateless WS gateway pods behind an L4/L7 load balancer using the existing Redis Pub/Sub (`krikbuzz:match:*`) or NATS fan-out, tune kernel `ulimit -n`, and drop stalled sockets (`bufferedAmount > 1MB`). 2. **Thundering-Herd Reconnects Against PostgreSQL:** A brief mobile carrier drop causing 40,000 fans to reconnect simultaneously with `?since=<seq>` would exhaust Postgres pools. *Mitigation:* Serve replays from per-pod ring buffers backed by Redis sorted sets (`match:${matchId}:balls`) plus client exponential backoff with random jitter.
3. **LLM Quota & Cost Exhaustion on Chat / Ask:** Unthrottled chat moderation and Ask queries would trip Gemini RPM limits. *Mitigation:* Keep Tier-1 deterministic filtering and Redis sliding-window rate limits (`5 msgs / 10s`) in front of LLM moderation, and serve repeated Ask queries from Redis keyed by `(matchId, latestSeq, normalizedQuestionHash)`.
