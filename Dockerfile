# syntax=docker/dockerfile:1.7
# Multi-stage production image for @adaptic/backend.
#
# Stage layout:
#   1. deps     - install full dependency tree (dev + prod) for the build
#   2. builder  - run the 8-step codegen pipeline + dual tsc compilation, then prune to prod deps
#   3. runtime  - distroless-style slim runtime, copy only the artifacts needed at runtime
#
# The entrypoint is the compiled Apollo Server, preceded by
# `prisma migrate deploy` against DIRECT_DATABASE_URL.
#
# Migrations used to run as a separate Cloud Run Job (see cloudbuild.yaml)
# before each revision was promoted. The 2026-09-12 move to Railway retired
# that job without replacing it, so from then on nothing applied migrations at
# all: a schema field could ship, be published, and be served while the column
# behind it did not exist, and the first query selecting it failed in
# production. A schema and its migration have to arrive together, so the
# migration now runs where the image runs.
#
# It fails the boot rather than degrading. A server answering queries against a
# schema the database does not have is worse than one that does not start: the
# first failure is then a deploy that visibly refuses, not a resolver error
# reaching a caller. Concurrent replicas are safe — `migrate deploy` takes a
# Postgres advisory lock, so one applies while the others wait.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS deps
ENV HUSKY=0
WORKDIR /app
COPY package.json package-lock.json* ./
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --no-audit --no-fund --include=dev

FROM node:${NODE_VERSION}-bookworm-slim AS builder
# `npm run build` compiles the package as a chain of `tsc` projects, one
# process each (scripts/tsc-projects/tsc-projects.mjs): the generated TypeGraphQL tree,
# the per-model CRUD files in shards, then everything else against their
# declarations. A single `tsc` over the whole program held every file's syntax
# tree and checker state at once and grew with the model count until it sat at
# its heap ceiling; split, a process holds one project plus declarations, so
# the peak is the largest project's. If that heap is exceeded anyway, `tsc`
# aborts with SIGABRT (exit 134, "Ineffective mark-compacts near heap limit"),
# which surfaces as an opaque build step failure rather than a type error.
# 12288 MB is the one heap for every build path (package.json, CI, publish,
# this image). Keep it a few GB below the build machine's RAM
# (cloudbuild.yaml `machineType`) so V8 hits its own limit and reports a heap
# error, instead of the kernel OOM-killing the container and reporting exit
# 137 with no diagnosis at all.
ENV HUSKY=0 \
    SKIP_PRISMA_VERSION_CHECK=true \
    NODE_OPTIONS=--max-old-space-size=12288
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm run build \
  && npm prune --omit=dev \
  && rm -rf /root/.npm /tmp/* /var/tmp/*

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    HUSKY=0
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 1001 --gid 0 --shell /sbin/nologin --home /app adaptic
COPY --from=builder --chown=adaptic:0 /app/node_modules ./node_modules
COPY --from=builder --chown=adaptic:0 /app/dist ./dist
COPY --from=builder --chown=adaptic:0 /app/prisma ./prisma
COPY --from=builder --chown=adaptic:0 /app/package.json ./package.json
USER adaptic
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--"]
# The image must boot identically whether the platform invokes this CMD or an
# equivalent configured start command. Both therefore go through `npm start`,
# which is the single definition of the boot sequence: resolve the known
# rolled-back migration, apply pending migrations, then exec the server under
# an explicit heap ceiling. Encoding the sequence twice — once here and once
# in a platform setting — lets the two drift, and the drift is invisible until
# a boot behaves differently from the one that was tested.
CMD ["npm", "run", "start"]
