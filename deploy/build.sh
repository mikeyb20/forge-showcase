#!/usr/bin/env bash
# Build the web frontend (frontend/dist) on the host, then build + start the
# Docker stack. Run from anywhere. Requires: node/npm, docker + compose plugin.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Building frontend (frontend/dist) …"
cd "$ROOT"
[ -d node_modules ] || npm ci
npm run build --workspace frontend

echo "==> docker compose up -d --build …"
cd "$ROOT/deploy"
if [ ! -f .env ]; then
  echo "ERROR: deploy/.env not found. Copy deploy/.env.example to deploy/.env and fill it in." >&2
  exit 1
fi
docker compose up -d --build

echo "==> Done. Check health:  curl -fsS http://localhost:8080/api/health"
