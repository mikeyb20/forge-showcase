# syntax=docker/dockerfile:1
# Multi-stage build for the Forge server. The frontend (frontend/dist) is built
# on the host and copied in (see deploy/build.sh) to avoid pulling the whole npm
# workspace — including the mobile/expo deps — into the image build.

# ---- C++ builder ----
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential cmake git pkg-config ca-certificates \
        libpq-dev libsodium-dev zlib1g-dev libcurl4-openssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# nlohmann/json + Catch2 are fetched via FetchContent at configure time (needs git + network).
COPY server/ ./server/
RUN cmake -S server -B server/build -DCMAKE_BUILD_TYPE=Release \
 && cmake --build server/build -j"$(nproc)" --target forge-server forge-image-helper

# ---- runtime ----
FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
        libpq5 libsodium23 zlib1g libcurl4 curl ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/forge
COPY --from=build /src/server/build/forge-server ./forge-server
# Thumbnails are decoded in this helper, found next to forge-server (audit S-07).
COPY --from=build /src/server/build/forge-image-helper ./forge-image-helper
COPY server/src/db/migrations ./migrations
COPY frontend/dist ./frontend-dist
ENV FORGE_CONFIG=/etc/forge/server.conf
# Run as an unprivileged user, not root (audit A-26). A forgedata volume made by an older
# image is owned by root: fix it once with
#   docker compose run --rm -u root forge chown -R 10001:10001 /data
RUN groupadd --system --gid 10001 forge \
 && useradd --system --uid 10001 --gid forge --home-dir /data --shell /usr/sbin/nologin forge \
 && mkdir -p /data/storage && chown -R forge:forge /data
USER forge
EXPOSE 8080
# Ensure the storage dir exists on the mounted volume before starting.
CMD ["sh", "-c", "mkdir -p /data/storage && exec /opt/forge/forge-server"]
