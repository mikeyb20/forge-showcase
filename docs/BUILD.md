# Build, test and run

How-tos for a fresh cloud container or a box like homebox. Test strategy and the manual,
observation and phone flows are in [`testing.md`](testing.md); hosting and deploy steps are in
[`hosting-homebox.md`](hosting-homebox.md).

## One-time setup (fresh Ubuntu container)

```bash
sudo apt-get install -y --no-install-recommends ninja-build ccache pkg-config \
  libpq-dev libsodium-dev libcurl4-openssl-dev zlib1g-dev ffmpeg
```

Node 22 and cmake are already in Claude cloud containers.

### Postgres
The server and its tests use the dev database in `server/config/server.conf`
(`forge` / `forge_dev_password`, db `forge` on localhost). Claude cloud containers have
Postgres 16 installed but stopped:

```bash
sudo pg_ctlcluster 16 main start
sudo -u postgres psql -c "CREATE ROLE forge LOGIN SUPERUSER PASSWORD 'forge_dev_password';"
sudo -u postgres createdb -O forge forge
sudo -u postgres psql -c "ALTER SYSTEM SET max_connections = 300;"
sudo pg_ctlcluster 16 main restart
```

The server suite starts many test servers, each with its own connection pool. At Postgres's
default of 100 connections the later DB tests fail or skip; `scripts/ci.sh` warns when the limit
is under 200.

On a fresh database the schema doesn't exist until `forge-server` starts once (migrations
run at startup). `scripts/ci.sh` does that boot for you.

## The merge gate: `scripts/ci.sh`

GitHub Actions jobs on this account never start ("recent account payments have failed"), so
the workflows in `.github/workflows/` are a description, not a gate. `scripts/ci.sh` runs the
same steps locally:

| Step | What |
|---|---|
| server-build | Debug build with AddressSanitizer in `server/build` (Ninja + ccache when present) |
| server-migrate | boots `forge-server` on :18080 once so migrations run, checks `/api/health` says database connected |
| server-tests | `forge-tests`; any skipped test fails the step (skips mean Postgres was unreachable) |
| npm-install | `npm ci`, only when `node_modules` is missing or older than `package-lock.json` |
| npm-test | SDK invariant scan + vitest in every workspace |
| sdk-typecheck, frontend-lint, frontend-build, mobile-tsc | type checks, lint, production web build |
| debt-ratchet | `scripts/debt-ratchet.sh` against `debt-limits.txt` |
| showcase-export | `scripts/showcase/test-export.sh`: the public-copy export's denylist, replacements and leak gate on a fixture repo (gitleaks case skipped without gitleaks) |
| e2e (`--e2e`) | `scripts/e2e-smoke.sh`: throwaway server on :18081 serving `frontend/dist`, `e2e/smoke/core.mjs` in Chrome, sanitizer check |

Logs: `/tmp/forge-ci/<rev>/<step>.log` (`FORGE_CI_DIR` moves them). The last lines are a
summary block; paste it into the PR. `--server` or `--web` runs one half.

## Fast loop while fixing a bug

```bash
scripts/test.sh server "[todos]"   # incremental build + Catch2 filter
scripts/test.sh web frontend       # one JS workspace
```

## Running Forge

- `scripts/dev.sh`: Debug server on :8080 + Vite on :3000, from your checkout.
- `scripts/run-main.sh`: latest `origin/main` in its own worktree (`../forge-main-run`),
  served on :8088 with the web app built in. Leaves your checkout alone; refuses to update
  that worktree if it has uncommitted changes.
- Release build + install on homebox: `scripts/hosting/deploy.sh` (Michael runs it; it
  refuses a dirty tree and writes a PASS/WARN/FAIL log).

## Traps

- The e2e smoke needs `ffmpeg` and Chrome. In Claude cloud containers use
  `FORGE_CHROME=/opt/pw-browsers/chromium` (the script finds it). The Library step expects
  "no library" when no kiwix-serve runs behind `/kiwix/`.
- Running the smoke many times in a row straight against the API port can hit the rate
  limiter (HTTP 429). Wait a minute, or point `FORGE_BASE` at the Vite dev server (:5173).
- `deploy.sh` trims `node_modules` to the web packages, so building the APK from the same
  checkout needs a full `npm ci` first.
- DB tests that can't reach Postgres SKIP and look green; `scripts/ci.sh` treats skips as failures.
