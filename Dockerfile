# The image Railway builds (see railway.toml). Works with a plain
# `docker build` / `docker run` too.
#
# One container runs both halves, exactly as `npm start` does on a machine: the
# Next front end on $PORT, which the public domain is routed to, and the Express
# API on 3001, internal to the container. See scripts/start.mjs.
#
# Debian rather than Alpine: Playwright's Chromium is built against glibc and
# does not run on musl.

# ---------------------------------------------------------------- front end ---
FROM node:24-bookworm-slim AS web
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# The /api proxy destination is compiled in here (web/next.config.ts), so it is
# the default 127.0.0.1:3001 — which is where the API listens below. Tailwind
# and TypeScript are only needed to build, so they are pruned afterwards.
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && rm -rf .next/cache

# ------------------------------------------------------------------ runtime ---
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Two malloc arenas instead of glibc's default of eight per core. Each thread
# that allocates gets an arena of its own, and memory freed into one is not
# handed back to the system while the arena still holds anything — so the
# libuv pool, sharp/libvips' worker threads and zlib leave the resident size
# at the high-water mark of the busiest moment, on a host that bills RAM by
# the minute. sharp's own docs name glibc fragmentation as the cause of
# "memory leaks" reported against it on Linux. Chromium has its own allocator
# and is unaffected. Not measured here (no Linux on the dev machine): watch the
# idle line on Railway's memory graph after a deploy that includes this.
ENV MALLOC_ARENA_MAX=2

# HTTPS is terminated at Railway's edge, and Next sits between it and Express —
# so trust exactly that one loopback hop. Next passes the edge's X-Forwarded-For
# and -Proto through untouched, which is what makes req.ip the visitor (rate
# limits) and req.secure true (the Secure flag on the session cookie).
ENV TRUST_PROXY=1

# Everything that must outlive a redeploy is a file, and a container's own disk
# is wiped on every deploy — so they all live on the volume mounted at /data.
# Set here rather than in the entry script so that one-off commands
# (`npm run reset-password` over `railway ssh`) open the same database.
ENV DB_FILE=/data/data.db \
    FIGMA_TOKEN_FILE=/data/figma-token.txt \
    CLICKUP_TOKEN_FILE=/data/clickup-token.txt

WORKDIR /app

# tini as PID 1: Chromium leaves renderer processes behind when it exits, and
# something has to reap them or they pile up as zombies over a long uptime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
# --ignore-scripts skips the postinstall, which would download full Chromium as
# well as the headless shell. Every launch here is headless, so only the shell
# is ever run — installed on its own below, with the system libraries and fonts
# it needs. Nothing else in the tree has an install script that matters on
# Linux: sharp ships prebuilt binaries as optional dependencies.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npx playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm

COPY server.js ./
COPY lib/ ./lib/
COPY scripts/ ./scripts/
COPY --from=web /app/web ./web
RUN mkdir -p /data

EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "scripts/docker-start.mjs"]
