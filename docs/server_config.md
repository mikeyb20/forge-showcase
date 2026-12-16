# Server Configuration Reference

Complete reference for `server/config/server.conf`. The server reads this file on startup via the `Config` class.

## Format

Simple `key=value` format. Whitespace around `=` is trimmed.

**A `#` anywhere on a line starts a comment**, not just at the start of the line (`server/src/util/Config.cpp`, comment stripping in `Config::load`). A literal value containing `#` is silently truncated: `password=ab#cd` is read as `password=ab`. Keep secrets out of the file and use `${VAR}` instead; comments are stripped *before* `${VAR}` expansion, so an environment value containing `#` is safe.

```ini
# This is a comment
key=value
```

**Config file location.** Resolution order: `--config <path>` CLI flag → `FORGE_CONFIG` env var → the dev default `../config/server.conf` (relative to `server/build`). The Docker image sets `FORGE_CONFIG=/etc/forge/server.conf`. The port can be overridden independently with `--port <n>` (or a bare positional port); the override wins over the `port` key in the loaded config. See `server/src/main.cpp:10-34`.

**Environment-variable interpolation.** Any value may contain `${VAR}` references, expanded against the process environment at load time (undefined → empty string). This keeps secrets out of the committed config — e.g. `jwt_secret=${FORGE_JWT_SECRET}` and `db_connection=host=postgres dbname=forge user=forge password=${FORGE_DB_PASSWORD}`. See [`../deploy/server.conf`](../deploy/server.conf) for the deployment template.

**Environment variables never override keys directly.** There is no `FORGE_PORT`-style override: the file is the only source of values, and the environment only reaches it through `${VAR}` placeholders. Two consequences:

- A literal value in the file always wins. If a host has an `EnvironmentFile=` (e.g. `/etc/forge/forge.env`) but the config file holds a literal `password=...`, the env file is ignored for that key and the two can silently drift. Reference the variable instead: `password=${FORGE_DB_PASSWORD}`.
- A misspelled or unset `${VAR}` expands to an empty string with no warning. An empty `jwt_secret` stops startup; an empty DB password shows up only as a connection failure.

See [Production deployments](#production-deployments) for the two supported layouts.

---

## Configuration Keys

### Server

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `listen_address` | string | `127.0.0.1` | IP address to bind the TCP listener to. Default is `127.0.0.1` — local-only (`server/src/core/Server.cpp:260`). Set `0.0.0.0` to bind all interfaces for LAN or phone access. |
| `port` | int | `8080` | TCP port number. Must be 1-65535. |
| `max_connections` | int | `1024` | Maximum concurrent TCP connections. Limited by system file descriptor limit (`ulimit -n`). |
| `connection_timeout_seconds` | int | `60` | Idle connection timeout. Connections with no activity for this duration are closed. |
| `server_name` | string | `Forge` | Human-readable server name returned by `GET /api/v1/invites/validate` and surfaced to mobile clients during onboarding. |
| `trusted_proxies` | string (CSV) | _(empty)_ | Comma-separated IPs of trusted reverse proxies. When the socket peer is one of these, the rate limiter and access logs use the real client IP from `X-Forwarded-For` (rightmost entry); otherwise the socket peer is used. Empty = trust nothing (safe default). Set this when behind Tailscale `serve`, Caddy, or any proxy. The refresh-token and games-pass cookies' `Secure` flag follows `X-Forwarded-Proto: https` only when the request came through one of these proxies; a client cannot set it by sending the header itself. |

### First-admin bootstrap

On startup, **if the `users` table is empty**, the server creates one admin account from these keys (idempotent — no-op once any user exists). This unblocks a fresh deployment, where signup needs an invite and invites need an admin. Typically env-fed (`bootstrap_admin_password=${FORGE_ADMIN_PASSWORD}`); safe to leave set after first boot.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `bootstrap_admin_username` | string | _(empty)_ | First admin's username. All three keys must be set for bootstrap to run. |
| `bootstrap_admin_email` | string | _(empty)_ | First admin's email. |
| `bootstrap_admin_password` | string | _(empty)_ | First admin's password (≥ 12 chars; hashed with Argon2 — never stored plaintext). Rotate after first login. |

### Database

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `db_connection` | string | _(required)_ | PostgreSQL connection string in libpq format: `host=localhost port=5432 dbname=forge user=forge password=...` |
| `db_pool_size` | int | `5` | Number of persistent database connections in the pool. Should be ≥ `worker_threads`. |
| `db_acquire_timeout_ms` | int | `5000` | How long a request waits for a free pool connection before failing. |
| `db_startup_retry_seconds` | int | `20` | E7: at start, how long forge-server keeps trying `db_connection` before it exits 1 (systemd then restarts it every 5 s). Keep it under `deploy.sh`'s 30 s health wait. Without `db_connection` the server starts without a database (tests, tools). |
| `log_slow_query_ms` | int | `100` | Queries slower than this are logged as slow. |

### Storage

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `storage_path` | string | `./storage` | Root directory for uploaded files. Relative to the server binary's CWD. Must be writable. |
| `max_upload_bytes` | int | `10737418240` | Maximum size of one uploaded file in bytes (default 10 GiB). Applies to simple multipart uploads and to the declared `total_size` of a chunked upload; both get `413 Payload Too Large` when over. Separately, a single HTTP request body is capped at 50 MiB by the parser, so larger files must use chunked upload. A value ≤ 0 or non-numeric falls back to the default with a warning. |
| `storage_browse_roots` | string | *(empty)* | Comma-separated absolute folders an admin may browse in the storage map's folder picker (`/assistant/settings`, fix list 25). Empty = picker off (paths are typed). These are the security boundary and can't be changed from the web UI: every browsed path must resolve (symlinks followed) inside one of them, and only folder names are shown. `/`, relative paths and paths with `..` are ignored with a warning; at most 20. On homebox: `/srv/forge/storage,/srv/models,/mnt/storage/library,/mnt/storage/forge-backup` (never the 4 TB drive's top level, which holds personal files). See [storage-layout.md](storage-layout.md). |
| `ffmpeg_path` | string | `ffmpeg` | ffmpeg binary (name on `PATH` or absolute path) used by a background worker to precompute per-file visual tracks (`GET /api/v1/media/:id/visual`), cached at `<storage_path>/visual/<file_id>.v1.bin`. Spawned without a shell, one at a time, killed after 120 s. If it is missing or decoding fails, the endpoint returns `503 Visualizer data unavailable` for that file until restart. |

### Authentication

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `jwt_secret` | string | _(required)_ | Secret key for HMAC-SHA256 JWT signing. In `mode=production` the server refuses to start unless it is at least 32 characters and contains none of the sample markers (`change-in-production`, `change_me`, `changeme`, `dev-testing-secret`, `<openssl`, `example`, `placeholder`). Make one with `openssl rand -hex 32`. |
| `jwt_access_ttl_seconds` | int | `900` | Access token lifetime (default 15 minutes). |
| `jwt_refresh_ttl_seconds` | int | `604800` | Refresh token lifetime (default 7 days). |
| `totp_key` | string | _(empty)_ | Audit S-06: the two-step login secrets' own key, exactly 64 hex characters (`openssl rand -hex 32`), set as `totp_key=${FORGE_TOTP_KEY}` with the value in `forge.env`. When set, Forge re-encrypts every stored two-step secret from the old `jwt_secret`-derived key to this one at startup (rows already on it are left alone) and keys recovery-code hashes on it (S-11), so rotating `jwt_secret` no longer breaks two-step. Changing or losing `totp_key` does: everyone with two-step on then needs an admin reset and re-enrolment. A malformed value stops startup; unset keeps the old behaviour, with a warning in production. Once it is set and Forge has started, running an older binary needs the database restored from before (the old binary can't read the moved secrets). |

### Frontend

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `frontend_dist_path` | string | `../../frontend/dist` | Path to the frontend build output directory. Relative to server binary CWD (`server/build/`). Used for static file serving and SPA fallback. |
| `downloads_path` | string | (empty) | Folder served without login at `/downloads` (list, newest first), `/downloads/<name>` and `/downloads/forge-latest.apk` (302 to the newest `forge-*.apk`). Flat folder; dotfiles and subfolders are not listed. Empty = `/downloads` answers 404. homebox: `/srv/forge/downloads` (docs/hosting-homebox.md, "Phone app downloads"). |
| `games_path` | string | (empty) | Game demo builds (fix list 80), made by `deploy/games/build-games.sh` (docs/games.md). Served to signed-in users with the games pass cookie at `/games/<slug>/manifest.json` (never cached) and `/games/<slug>/b/<commit>/<file>` (cached a year, immutable). Forge only reads it, except `requests/` where admin Rebuild / Make live / Roll back drop request files (mode 0640). Empty = every `/games/*` route and `/api/v1/games/*` answers 404 or an empty list. homebox: `/srv/forge/games`. |
| `games_listen_port` | int | `0` | Audit S-03: a second listener (on `listen_address`) that serves `/games/*` and nothing else, for the games origin; the main listener then serves no `/games/*`. 0 = off (games on Forge's own origin). homebox: `8081`, behind `tailscale serve --https=8443`. Needs `games_origin`. |
| `games_origin` | string | _(empty)_ | Audit S-03: the browser origin of `games_listen_port`, `https://host[:port]` with no path (homebox: `https://homebox.<tailnet>.ts.net:8443`). Start links point at it, Forge's pages may frame it (`frame-src`), and `/games/*` may be framed only by `allowed_origins`, so set those too. Used only while `games_listen_port` is set; anything but a bare origin is ignored with a log line. |

### Logging

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `log_level` | string | `info` | Minimum log level: `debug`, `info`, `warn`, `error`. |
| `log_buffered` | bool | `true` | Write INFO/DEBUG lines in batches (at most about 1 s late); WARN and ERROR go out at once. `false` writes every line immediately. |
| `log_categories` | string | `all` | Category filter for Logger output. `all` enables everything, or specify comma-separated categories (e.g., `auth,files,chat`). |
| `log_file` | string | _(empty)_ | Log output file path. Empty ⇒ **stderr** (not stdout). When set, the logger writes to stderr **and** this file. Output is **JSON lines** — one object per line; every request is logged as an `http` entry with `request_id` (equal to the `X-Request-Id` response header), `method`, `path`, `status`, `duration_ms`, `client_ip`, and `user_id` when authed. The dev config points this at `./forge-server.log` (→ `server/build/forge-server.log`). |

### Rate Limiting

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `auth_rate_limit_max` | int | `10` | Maximum token bucket size for auth endpoints (signup, login, refresh). |
| `auth_rate_limit_refill` | int | `1` | Token refill rate per second for auth rate limiter. |
| `login_lockout_threshold` | int | `5` | Failed sign-ins in a row before one account is locked at one client IP (audit S-05: per account and IP, so wrong passwords from one address never lock the owner out from another; the IP is the trusted-proxy one, see `trusted_proxies`). Wrong two-step codes count per account from every IP. `0` turns the lockout off. |
| `login_lockout_base_seconds` | int | `30` | First lock. Each further failure doubles it. |
| `login_lockout_max_seconds` | int | `900` | Cap on the doubling (15 min). |
| `login_lockout_reset_seconds` | int | `3600` | Failures older than this are forgotten. A successful sign-in also clears the count. |
| `login_ceiling_failures` | int | `50` | Audit S-05 backstop: failed sign-ins on one account from every IP together within `login_ceiling_window_seconds`. Past it, an account with two-step on still signs in with the right password and a code (never locked); an account without two-step gets one try per `login_ceiling_delay_seconds` (429 with Retry-After in between) instead of a lock. `0` turns it off. |
| `login_ceiling_window_seconds` | int | `900` | The ceiling's window (15 min, sliding). |
| `login_ceiling_delay_seconds` | int | `60` | Over the ceiling, without two-step: time between tries on that account. |
| `password_checks_per_second` | int | `20` | Server-wide cap on password checks (sign-in, sign-up, password change, password re-checks). Each check runs Argon2 on the server's main thread for about 15 ms, so past this rate the route answers 429 with `Retry-After: 1` before hashing. Bursts up to the same number. A refused check is not a "Login failed" line, so fail2ban ignores it; the log says "Password checks refused" at most every 10 s. `0` = no cap. Stopgap until the checks move off the main thread (audit A-18). |
| `two_step_required_for_admins` | bool | `false` | When `true`, every admin route answers 403 "Turn on two-step login in Settings > Account to use admin pages" to an admin whose two-step login is off. Enrol first, then turn this on. |
| `general_rate_limit_max` | int | `constants::GENERAL_RATE_LIMIT_MAX` | Maximum token bucket size for all non-auth API endpoints (per-IP). |
| `general_rate_limit_refill` | int | `constants::GENERAL_RATE_LIMIT_REFILL` | Token refill rate per second for the general rate limiter. |
| `ws_rate_limit_max` | int | `30` | Token bucket size for inbound WebSocket messages, per connection. |
| `ws_rate_limit_refill` | int | `15` | Token refill rate per second for the WebSocket limiter. |
| `ws_query_token` | bool | `true` | Accept the old `/ws?token=` form (phone builds from before 2026-12-13). New clients send the token in `Sec-WebSocket-Protocol`. Set `false` once every phone is updated, so no token can reach a URL. |
| `query_access_token` | bool | `true` | Accept a full login (access) token in `?token=` on media, image and download links, for phone builds from before 2026-12-13. New clients put the read-only `media_token` there. Set `false` once every phone is updated, so a login token can never sit in a URL or a proxy log. |

### Migrations

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `migrations_path` | string | `../src/db/migrations` | Directory containing `NNN_name.sql` migration files. Relative to server binary's CWD (`server/build/`). |

### CORS

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `allowed_origin` | string | _(empty)_ | Allowed CORS origin for cross-origin requests. Set to `http://localhost:3000` during development (Vite dev server). In development an empty value falls back to `http://localhost:3000` with a warning. |
| `allowed_origins` | string | _(empty)_ | Comma-separated list of allowed browser origins, for example `https://forge.example.com,https://box.tailXXXX.ts.net`. Read together with `allowed_origin` (both are used, list first). A request whose `Origin` is in the list gets it echoed in `Access-Control-Allow-Origin` (with `Vary: Origin`); the WebSocket refuses any other browser origin. |
| `hsts_max_age` | int | `31536000` | `Strict-Transport-Security` max-age in seconds on every response; `0` turns HSTS off. Browsers ignore it over plain HTTP, so localhost and LAN dev are unaffected. |
| `hsts_include_subdomains` | bool | `false` | Adds `includeSubDomains` to HSTS. Leave off unless every subdomain of the site's domain is HTTPS. |
| `mode` | string | `development` | `development` or `production` (also `dev`/`prod`). Production refuses to start unless `allowed_origins` or `allowed_origin` is set and every entry is not `*` and starts with `http://` or `https://`. Any other value stops startup. |

### External APIs

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `github_api_token` | string | _(empty)_ | GitHub personal access token. Optional — increases rate limit from 60 to 5000 req/hr. |
| `github_cache_ttl_seconds` | int | `3600` | How long to cache GitHub API responses (default 1 hour). |
| `github_default_owner` | string | _(empty)_ | Add from GitHub (Projects page, admins only): the GitHub owner used when a repo is typed as a bare `name`. Empty means the owner must be typed (`owner/name`); a bare name then answers 400. Forge looks up only the one named repo (`GET /repos/{owner}/{name}` with `github_api_token`), never a list. |
| `github_api_url` | string | `https://api.github.com` | GitHub API base, no trailing slash. Change only for tests and benchmarks (a local stand-in for GitHub). |
| `weather_cache_ttl_seconds` | int | `1800` | How long to cache a forecast per location + units (default 30 minutes). Geocoding results are cached separately for 24 hours. |
| `weather_forecast_url` | string | `https://api.open-meteo.com/v1/forecast` | Open-Meteo forecast endpoint. Change only for tests or a self-hosted Open-Meteo. Weather needs no API key; free use is non-commercial and under 10,000 calls a day (CC-BY 4.0, credited in the widget). |
| `weather_geocode_url` | string | `https://geocoding-api.open-meteo.com/v1/search` | Open-Meteo geocoding endpoint (location name → coordinates; data from GeoNames). Change only for tests or self-hosting. |
| `fx_valet_url` | string | `https://www.bankofcanada.ca/valet` | Bank of Canada Valet API base for the Exchange Rate widget (`GET /api/v1/dashboard/fx` reads `{fx_valet_url}/observations/FX???CAD/json?recent=5`). No key. Cached 6 h per series; on a failed refresh the last value is served marked stale. Change only for tests. |
| `automation_repo`, `automation_branch`, `automation_owner_username` | string | _(empty)_, `main`, _(empty)_ | Besides the briefs import ([hosting-homebox.md](hosting-homebox.md), *Briefs import*; full list in `server/config/server.conf`), these drive the To-dos and Focus Projects widgets: the owner's list in `GET /api/v1/todos` and `GET /api/v1/dashboard/focus-projects` read `state/todos.json`, `state/project-focus.json` and `state/project-notes.json` from that repo and branch through `github_api_token` (cached 10 min, 4 s timeout, fetched on the background worker: the first read after a start answers `202 {"pending": true}` and the client asks again; an expired copy is served while a new one is fetched, fix-list item 27). Only the user named `automation_owner_username` may read them (403 for everyone else); empty `automation_repo`, or any invalid `automation_*` value, answers 503. |
| `automation_clone_path` | string | _(empty)_ | A git clone of `automation_repo` on this machine, owned by the service user (e.g. `/var/lib/forge/automation`). Fix list 41: the automation owner's to-dos are rows in Forge (changes are instant and work while GitHub is down) and `TodoSyncService` keeps them in step with `state/todos.json` on its own thread: about 0.8 s after a change (a burst is one batch), every 2 minutes, and on a list read when the last sync is over 30 s old. One sync: `git fetch origin <automation_branch>`, `git reset --hard origin/<automation_branch>`, and when Forge has changes to send, `python_path -I <clone>/scripts/todos.py apply --file <clone>/.git/forge-todos-batch.json` (every queued change, with its own op id and time), `git add state/todos.json`, `git commit` (author `Forge`, `todos: apply N changes from Forge`) and `git push origin HEAD:<automation_branch>`, all within 30 s; then the clone's `state/todos.json` is read back into the owner's rows (items with no change still queued take the repo's version; new ones are added; pruned ones removed). A push rejected by a newer automation commit is run again on top, up to 3 times; any other failure resets the clone to `origin/<automation_branch>`, keeps the changes queued and retries with backoff (5 s up to 5 min). `todos.py apply` never applies the same op twice and skips a change older than the item's last change in the repo (newest wins). Forge never edits `state/todos.json` itself. Empty = the owner's list is read-only in Forge (read from GitHub; changes answer 503). Must be an absolute path without `..`. Only used while `automation_repo` is set. |
| `automation_todos_sha256` | string | _(empty)_ | Audit S-01: sha256 of each `scripts/todos.py` version this box trusts to run, comma separated (64 hex digits each). Every sync hashes the fetched script; a version that is neither listed here nor approved by an admin in Settings > Admin > Server config (password + two-step code; kept in `runtime_config` `todo_sync_approved_sha256`, last 5) is never run: changes stay queued, the list still reads in, the sync state says `needs_review` and every admin gets one notification per version. Empty = every version needs an approval. Get the value with `sha256sum <clone>/scripts/todos.py`. A malformed value turns to-do changes off with a log line. |
| `automation_git_ssh_key_path` | string | _(empty)_ | Private deploy key (write access to `automation_repo` only) used for `git fetch` and `git push` in `automation_clone_path`, as `ssh -i <path> -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes`. Absolute path of letters, digits and `. _ / -` only (git runs the ssh command through a shell); anything else turns to-do changes off with a log line. Empty = ssh's own defaults for the service user. Never logged. |
| `python_path` | string | `python3` | Python 3 used to run the automation repo's `scripts/todos.py` (name on `PATH` or absolute path). Spawned without a shell. |
| `git_path` | string | `git` | git used in `automation_clone_path` (name on `PATH` or absolute path). Spawned without a shell, with `GIT_TERMINAL_PROMPT=0`. |
| `expo_access_token` | string | _(empty)_ | Expo push access token, sent as `Authorization: Bearer` on push requests to Expo. |
| `assistant_enabled` | bool | `false` | Turns on the local LLM assistant (`POST /api/v1/assistant`). See [assistant.md](assistant.md). |
| `assistant_llm_url` | string | `http://127.0.0.1:8091` | OpenAI-compatible model server (`forge-llm.service`, or Ollama at `http://127.0.0.1:11434`). Keep it on localhost. |
| `assistant_llm_model` | string | `qwen3-4b-instruct-2507` | Model name sent with each request. llama-server ignores it; Ollama needs its tag. |
| `assistant_models_dir` | string | `/srv/models` | Folder the LLM settings page lists local models from: `*.gguf` files at its top level only (no sub-folders, no symlinks, names and sizes only, never read). Merged with the endpoint's `GET /v1/models` for the model dropdowns. |
| `assistant_timeout_seconds` | int | `20` | Per-request timeout for the model. |
| `assistant_max_tokens` | int | `256` | Cap on the model's answer (one skill pick). |
| `assistant_llm_label` | string | `Qwen3-4B (local)` for the default model, else `<model> (local)` | Label shown under replies from the local model. Set `assistant_llm_url=` (empty) to have no local model. |
| `assistant_routing` | bool | `true` | Route like MoE: a router call picks one skill group, then only that group's skills go to the model ([assistant.md](assistant.md#routing-route-like-moe)). The LLM settings page overrides it. |
| `assistant_llm_context_length` | int | `4096` | The local model's context per request (llama-server's `-c` divided by `--parallel`). Forge drops the oldest history turns to fit; it does not change the model server. |
| `assistant_provider` | string | `local` | `local`: only the local model. `claude`: Claude answers, and the local model takes over for a turn when Claude can't be used (no key, the user's budget or the total ceiling reached, Anthropic spend limit, key rejected, Anthropic down after one retry). `claude` also offers the `answer` skill (general questions and chat) on Claude routes. These `assistant_*` model keys are the defaults of the admin LLM settings page (`/assistant/settings`); settings saved there (runtime_config `assistant_llm_settings`) win until cleared. |
| `assistant_claude_api_key` | string | `$ANTHROPIC_API_KEY` | Anthropic API key. Leave the key out of `server.conf`: put `ANTHROPIC_API_KEY=` in `/etc/forge/forge.env` (the default reads it from the environment). Never logged. |
| `assistant_claude_model` | string | `claude-opus-5-5` | Claude model id. Prices are built in for `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5`; any other model needs all four price keys below or Claude stays off. |
| `assistant_claude_max_tokens` | int | `4096` | Cap on one Claude answer (thinking included). |
| `assistant_claude_effort` | string | `low` | `output_config.effort`: `low`, `medium`, `high`, `xhigh` or `max`. Higher thinks more and costs more. |
| `assistant_claude_timeout_seconds` | int | `60` | Per-request timeout for Anthropic (one retry on 429/529/5xx/network). |
| `assistant_claude_admin_cap_usd` | number | `150` | Monthly Claude budget of each admin. When it is used up, that admin's questions go to the local model until the month (server local month) changes. If absent, the old `assistant_claude_monthly_cap_usd` is read as this amount. |
| `assistant_claude_user_cap_usd` | number | `10` | Monthly Claude budget of every other user; the same rule applies to each user on their own. |
| `assistant_claude_total_cap_usd` | number | `200` | Monthly ceiling for all users together, checked before the user's own budget: once it is reached, everyone's questions go to the local model until the month changes. Each call reserves an estimate (request bytes + 1000 as input tokens at the dearer of the input and cache-write prices, plus `assistant_claude_max_tokens` of output) before it is sent, so calls in flight can't pass the ceiling together. |
| `assistant_claude_monthly_cap_usd` | number | — | Replaced by `assistant_claude_admin_cap_usd` (PR 47 key, still read as the admin amount when the new key is absent). |
| `assistant_claude_price_input` / `_output` / `_cache_read` / `_cache_write` | number | per model | USD per million tokens, overriding the built-in table (Opus 5.5: 4 / 20 / 0.20 / 5). |
| `assistant_claude_base_url` | string | `https://api.anthropic.com` | Tests only. |

### Scheduler

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `scheduler_tick_seconds` | int | `30` | How often the background job scheduler (reminders, etc.) polls for due jobs. |
| `scheduler_batch_limit` | int | `50` | Maximum due jobs claimed per tick. |

### Backups

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `backup_status_path` | string | `/var/backups/forge/last-success` | File that [`scripts/backup.sh`](../scripts/backup.sh) rewrites with `date -Is` after every fully successful backup. `GET /api/v1/dashboard/stats` returns its content as `last_backup_at` (null when missing, empty, over 64 bytes or not an ISO timestamp); the System Stats widget flags it after 26 h. |
| `backup_alerts_enabled` | bool | `false` | When `true`, an hourly scheduler job (`backup_alert_check`) reads `backup_status_path` and, if the last successful backup is missing or older than 26 h, notifies every admin in-app and by push ("Forge backup is overdue", type `backup_status`, opens the dashboard). It repeats once every 24 h while the backup stays overdue, and sends one "Forge backup is back to normal" notice when a fresh backup appears. Alert state is kept in `runtime_config` under `backup_alert_state`, so restarts do not re-alert. Leave off on dev and test setups that do not run `scripts/backup.sh`. |
| `security_alerts_enabled` | bool | `false` | When `true`, a scheduler job (`security_alert_check`, every 60 s) notifies every admin in-app and by push (type `security`, opens Settings): "Forge: many failed logins" when 20 or more logins fail within 10 minutes (any accounts and addresses; at most one alert an hour), and "Forge: new admin sign-in" for a login to an admin account from an address that admin hasn't used in the last 30 days (an unknown address always alerts; T7), with the client IP the login route saw and the time in `automation_timezone` (default America/Toronto; an unknown zone falls back to UTC). Failed and successful logins are counted in memory by the `/api/v1/auth/login` route (401 and a handler's 429 count as failed); sign-ins are found as new session families in `sessions`, so a refresh never alerts. Sessions that exist when alerts are first switched on are not reported. State is kept in `runtime_config` under `security_alert_state`. See docs/incident.md. |

---

## Example Configuration

### Development

The checked-in file is the source of truth; this is an abridged copy.

```ini
# server/config/server.conf — development
# Server
listen_address=127.0.0.1
port=8080
max_connections=1024
connection_timeout_seconds=60

# Database
db_connection=host=localhost port=5432 dbname=forge user=forge password=forge_dev_password
db_pool_size=10

# Storage
storage_path=/var/lib/forge/storage
max_upload_bytes=10737418240

# Auth
jwt_secret=dev-testing-secret-key-change-in-production-32chars!
jwt_access_ttl_seconds=900
jwt_refresh_ttl_seconds=604800

# Rate Limiting
auth_rate_limit_max=10
auth_rate_limit_refill=1

# Logging
log_level=debug
log_categories=all
log_file=./forge-server.log

# CORS
allowed_origin=http://localhost:3000

# GitHub API (optional)
github_api_token=
github_cache_ttl_seconds=3600

# Weather (Open-Meteo, no key)
weather_cache_ttl_seconds=1800

# Frontend
frontend_dist_path=../../frontend/dist
```

### Production (example)

Real deployments use [`../deploy/server.conf`](../deploy/server.conf) (Docker) or the systemd layout below; this generic example shows the shape only. Put every secret behind `${VAR}`.

```ini
# server.conf — production
# Server
listen_address=0.0.0.0
port=8080
max_connections=4096
connection_timeout_seconds=30

# Database
db_connection=host=db.internal port=5432 dbname=forge user=forge password=${FORGE_DB_PASSWORD}
db_pool_size=16

# Storage
storage_path=/data/forge/storage
max_upload_bytes=10737418240

# Auth
jwt_secret=${FORGE_JWT_SECRET}
mode=production
jwt_access_ttl_seconds=900
jwt_refresh_ttl_seconds=604800

# Rate Limiting
auth_rate_limit_max=10
auth_rate_limit_refill=1

# Logging
log_level=info
log_categories=all
log_file=/var/log/forge/server.log

# CORS
allowed_origin=https://your-domain.com

# External APIs
github_api_token=<github-pat>
github_cache_ttl_seconds=3600
weather_cache_ttl_seconds=1800
backup_status_path=/var/backups/forge/last-success

# Frontend
frontend_dist_path=../../frontend/dist
```

---

## Production deployments

Forge has two supported production layouts. Both use the same rule: the config file holds `${VAR}` placeholders, and secrets live in one environment file.

| | Docker Compose | Bare-metal systemd (current prod host) |
|---|---|---|
| Files | [`deploy/docker-compose.yml`](../deploy/docker-compose.yml), [`deploy/server.conf`](../deploy/server.conf) | `forge.service` + `/etc/forge/server.conf` |
| Secrets | `deploy/.env` (template: [`deploy/.env.example`](../deploy/.env.example)) | `/etc/forge/forge.env` (template: [`deploy/systemd/forge.env.example`](../deploy/systemd/forge.env.example)) |
| Config path | `FORGE_CONFIG=/etc/forge/server.conf` inside the image | `FORGE_CONFIG` set in the unit |
| Postgres | `postgres` service in the compose stack | host `postgresql.service` |
| Unit | n/a | example: [`deploy/systemd/forge.service.example`](../deploy/systemd/forge.service.example); the live unit is not tracked, `systemctl cat forge.service` on the host is authoritative |
| Backups | `FORGE_BACKUP_PG_MODE=compose` (see [backups.md](backups.md)) | default `scripts/backup.sh` |

Checks after changing a DB password:

- The new password must be set in Postgres itself (`ALTER ROLE forge PASSWORD ...`) and in the env file. In Compose, `POSTGRES_PASSWORD` is only applied when the `pgdata` volume is first created, so editing `FORGE_DB_PASSWORD` in `deploy/.env` later does not change the database password.
- Grep the config file for a literal `password=`; it must read `password=${FORGE_DB_PASSWORD}`.
- The backup job reads `PGPASSWORD` from its own `/etc/forge/backup.env`; update it too.

---

## Validation Rules

| Key | Validation |
|-----|-----------|
| `port` | Must be 1-65535 |
| `max_connections` | Must be > 0 |
| `db_connection` | Must be non-empty; server exits 1 if the database is still unreachable after `db_startup_retry_seconds` |
| `db_pool_size` | Must be > 0 |
| `storage_path` | Directory must exist and be writable; server creates it if missing |
| `max_upload_bytes` | Must be > 0; otherwise the default is used and a warning is logged |
| `jwt_secret` | Must be non-empty; the server refuses to start if it is empty (`validateStartupConfig`). In production it must be ≥ 32 characters and not a sample value (enforced by `validateStartupConfig`). |
| `totp_key` | Empty, or exactly 64 hex characters (anything else stops startup). Empty in production logs a warning. |
| `mode` | `development`/`dev` or `production`/`prod`; anything else stops startup |
| `allowed_origin` / `allowed_origins` | In production: at least one set; every entry not `*` and starting with `http://` or `https://` |
| `jwt_access_ttl_seconds` | Must be > 0 |
| `jwt_refresh_ttl_seconds` | Must be > `jwt_access_ttl_seconds` |
| `log_level` | Must be one of: `debug`, `info`, `warn`, `error` |
| `log_categories` | `all` or comma-separated category names |
| `frontend_dist_path` | Warns if directory doesn't exist (static serving disabled) |

---

## Config Parser

The `Config` class in `server/src/util/` provides typed access:

```cpp
class Config {
public:
    static Config load(const std::string& path);

    std::string get(const std::string& key, const std::string& defaultValue = "") const;
    int getInt(const std::string& key, int defaultValue = 0) const;
    bool getBool(const std::string& key, bool defaultValue = false) const;

private:
    std::unordered_map<std::string, std::string> values_;
};
```

---

## Related Documents

| Document | Relationship |
|----------|-------------|
| `.claude/skills/http-server-platform/reference/architecture.md` | Config parser implementation, directory structure |
| `.claude/skills/http-server-platform/reference/build-system.md` | How config is loaded during startup |
| [archive/api_specification.md](archive/api_specification.md) | Rate limit values, auth token lifetimes referenced here |

## Failed sign-ins (for fail2ban / CrowdSec)

Every failed sign-in writes one INFO line in category `auth` with message `Login failed` and
context `client_ip` (the trusted-proxy address when set), `reason` (`bad_password`,
`unknown_user` or `locked`), `user_id` for a known account and `locked_seconds` while a lock
is on. The typed name and password are never logged. A locked account answers
`429 Too Many Requests` with `Retry-After`, the same for a real account and an unknown name.
Example line:

```
{"category":"auth","context":{"client_ip":"203.0.113.7","reason":"bad_password","user_id":3},"level":"INFO","message":"Login failed","timestamp":"..."}
```
