# syntax=docker/dockerfile:1
ARG NODE_VERSION=24.24.0
ARG ALPINE_VERSION=3.24

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS build
RUN npm install --global pnpm@12.31.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline \
 && pnpm build \
 && pnpm --filter @router/server --prod --legacy deploy /app

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION}
COPY --from=build /app /app
COPY --from=build /src/apps/web/dist /web
WORKDIR /app
USER node
ENV NODE_ENV=production \
    PORT=3000 \
    WEB_DIR=/web
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -qO /dev/null http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/main.js"]
