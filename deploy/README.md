# Forge deployment (Raspberry Pi + Tailscale + Docker Compose)

> **Live hosting is homebox with native systemd** (`deploy/homebox/`, steps in [`../docs/hosting-homebox.md`](../docs/hosting-homebox.md), D-89). The Docker Compose stack below was the first deployment (May 2026, D-84) and is kept for a Pi or a fresh box. The public edge kit is `deploy/pangolin/`; game build units are `deploy/games/`.

Self-contained deploy stack: `forge-server` + `postgres`, reached over **Tailscale**
(which terminates HTTPS via `tailscale serve` and injects `X-Forwarded-Proto/For`).
No Caddy/Let's Encrypt needed.

## Files
- `Dockerfile` — multi-stage build of `forge-server` (frontend `dist` is built on the host and copied in).
- `docker-compose.yml` — `forge-server` (published only on `127.0.0.1:8080`) + `postgres` + named volumes.
- `server.conf` — container config; secrets via `${VAR}` from `.env`.
- `.env.example` — copy to `.env` (gitignored) and fill in.
- `build.sh` — builds `frontend/dist` then `docker compose up -d --build`.

## First deploy
```bash
# On the Pi (Raspberry Pi OS 64-bit / Ubuntu 24.04 ARM64):
curl -fsSL https://get.docker.com | sh
curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up   # note the MagicDNS name

# Get the code, then:
cp deploy/.env.example deploy/.env     # fill in FORGE_* (use openssl rand for secrets)
#   set FORGE_HOSTNAME to the tailnet name, FORGE_ADMIN_* for the first admin
./deploy/build.sh                      # builds frontend + the stack

# Expose over HTTPS on the tailnet:
sudo tailscale serve --bg --https=443 http://127.0.0.1:8080
```
Then open `https://pi.<tailnet>.ts.net` (Tailscale installed on each device) and log in as the bootstrapped admin → create invites for other accounts.

## Notes
- **Build location:** building on the Pi is simplest (ARM-native). Alternatively build the image on an x86 box with `docker buildx build --platform linux/arm64`, and/or build `frontend/dist` on your dev box and copy it over.
- **trusted_proxies:** after first boot, check an access-log line's `client_ip`; if requests show the Docker gateway IP rather than the real tailnet client, set `FORGE_TRUSTED_PROXY` to that gateway IP.
- **Backups:** `scripts/backup.sh` with `FORGE_BACKUP_PG_MODE=compose` dumps through `docker compose exec` and backs up with restic; see [`docs/backups.md`](../docs/backups.md). For a one-off: `docker compose exec -T postgres pg_dump -U forge -Fc forge > forge-$(date +%F).dump`.
- **Changing the DB password:** `POSTGRES_PASSWORD` only takes effect when the `pgdata` volume is first created. After that, editing `FORGE_DB_PASSWORD` in `.env` does **not** change the database password and the server will fail to log in. Change it in Postgres first (`docker compose exec postgres psql -U forge -c "ALTER ROLE forge PASSWORD '...'"`), then update `.env` and restart.
- **Config rules:** environment variables reach the server only through `${VAR}` placeholders in `server.conf`; a `#` anywhere in a literal value starts a comment. See [`docs/server_config.md`](../docs/server_config.md#production-deployments).
- **Updates:** `git pull && ./deploy/build.sh`.
