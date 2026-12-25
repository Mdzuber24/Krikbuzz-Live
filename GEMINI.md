# Krikbuzz Live — Strict Workspace Rules

## Tech Stack & Non-Negotiable Constraints
- Monorepo layout: `apps/api` (Node.js 20+, TypeScript, Fastify, raw `ws`, Drizzle ORM, PostgreSQL, `ioredis`, Zod) and `apps/web` (React + Vite + TypeScript + Tailwind CSS).
- NEVER use Socket.IO. Always use the raw `ws` library so standard WebSocket clients can connect to `/ws?matchId=<id>&since=<seq>`.
- NEVER put business logic inside route handlers. Keep modular layers: `routes/` → `services/` → `db/`.
- Validate every HTTP request body and query parameter with Zod.
- Every file must compile cleanly under TypeScript `strict: true` with zero `any` types.

## Exact API Contract (Do Not Alter Paths, Status Codes, or Response Keys)
- `GET /api/health` → `200` `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `201` `{ "token": "...", "user": { id, email, name, role } }` (ALWAYS assign `role: "fan"`, ignore any `role` in body)
- `POST /api/auth/login` `{ email, password }` → `200` `{ "token": "...", "user": { id, email, name, role } }`
- `GET /api/matches` → `200` `{ "matches": [...] }`
- `GET /api/matches/:id/balls?since=<seq>` → `200` `{ "balls": [...] }` (every ball with `seq > since`, ascending)
- `WS /ws?matchId=<id>&since=<seq>` → JSON frames; every delivery has `"type": "ball"` and strictly increasing integer `"seq"`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`"0-5" | "6-10" | "11+"`) → `201` (409 if over started or duplicate)
- `GET /api/matches/:id/leaderboard` → `200` `{ "leaderboard": [...] }`
- `POST /api/matches/:id/chat` `{ text }` → `201` (`429` if >5 msgs in 10s, `422` if abusive)
- `POST /api/matches/:id/ask` `{ question }` → `200` `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` → Admin only (`401` unauthenticated, `403` for `fan` role)

## Execution Rules
- Before editing code, write a brief implementation plan listing exact file paths to create or modify.
- After finishing each prompt, run `npm run typecheck` and any relevant tests in the terminal and fix all errors before stopping.