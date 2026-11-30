FROM node:22-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

FROM base AS deps
RUN npm ci

FROM deps AS dev
COPY --chown=node:node src ./src
USER node
CMD ["node", "src/server.mjs"]

FROM deps AS builder
COPY src ./src
RUN npm run build

FROM base AS prod-deps
RUN npm ci --omit=dev

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
RUN install -d -o node -g node /app/data
USER node
CMD ["node", "dist/server.mjs"]
