FROM node:20-alpine AS builder

WORKDIR /app

# Copy workspace manifests first for optimal Docker layer caching.
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci

# Copy API source and compile TypeScript to apps/api/dist.
COPY apps/api ./apps/api
RUN npm run build --workspace=apps/api

FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci --omit=dev --workspace=apps/api --include-workspace-root

COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/drizzle ./apps/api/drizzle

EXPOSE 4000

CMD ["node", "apps/api/dist/server.js"]
