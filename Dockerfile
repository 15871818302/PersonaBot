FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY external/personal-bot/package.json ./external/personal-bot/package.json
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.base.json yakumo.yml ./
COPY external/personal-bot/tsconfig.json ./external/personal-bot/tsconfig.json
COPY external/personal-bot/src ./external/personal-bot/src
RUN pnpm run build

FROM node:22-alpine AS prod-deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY external/personal-bot/package.json ./external/personal-bot/package.json
COPY --from=builder /app/external/personal-bot/lib ./external/personal-bot/lib
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --chown=node:node deploy/koishi.yml ./koishi.yml
COPY --from=prod-deps --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/external/personal-bot ./external/personal-bot

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
CMD ["node", "node_modules/koishi/bin.js", "start"]
