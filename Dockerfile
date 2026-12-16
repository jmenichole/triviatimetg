# Copyright (c) 2026 Jamie Vargas. All rights reserved.
FROM node:20-bookworm-slim AS build
WORKDIR /app
# Toolchain only used if a prebuilt better-sqlite3 binary is unavailable.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:20-bookworm-slim
ENV NODE_ENV=production \
    DB_PATH=/var/lib/trivia/trivia.db \
    QUESTIONS_PATH=/app/data/questions.json \
    PORT=8080
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY data/questions.json ./data/questions.json
COPY data/dad-deck.json ./data/dad-deck.json
COPY assets ./assets
COPY public ./public
RUN mkdir -p /var/lib/trivia && chown -R node:node /var/lib/trivia
USER node
VOLUME ["/var/lib/trivia"]
# Mini App, its API and /healthz.
EXPOSE 8080
CMD ["node", "dist/index.js"]
