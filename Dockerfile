# syntax=docker/dockerfile:1.7

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NUXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
WORKDIR /app

FROM rust:1-slim-bookworm AS rust-native
WORKDIR /build/native/jxl-encoder
COPY native/jxl-encoder/Cargo.toml native/jxl-encoder/Cargo.lock native/jxl-encoder/build.rs ./
COPY native/jxl-encoder/src ./src
RUN cargo build --release --locked \
  && mkdir -p /native \
  && cp target/release/libnokiy_jxl_encoder.so /native/nokiy-jxl-encoder.node

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
LABEL org.opencontainers.image.source="https://github.com/reonokiy/nokiy.net"
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV NITRO_PORT=3000
ENV NITRO_HOST=0.0.0.0
ENV NUXT_CONTENT_SQLITE_PATH=/tmp/nuxt-content.sqlite

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=rust-native --chown=1000:1000 /native/nokiy-jxl-encoder.node ./native/jxl-encoder/nokiy-jxl-encoder.node
COPY --from=build --chown=1000:1000 /app/.output ./.output
COPY --from=build --chown=1000:1000 /app/dist/server ./dist/server
COPY --from=build --chown=1000:1000 /app/migrations ./migrations
COPY --from=build --chown=1000:1000 /app/package.json ./package.json
RUN chmod -R a+rX /app/.output /app/dist/server /app/migrations /app/native

USER 1000:1000
EXPOSE 3000 9080
CMD ["node", ".output/server/index.mjs"]
