Forge Hub (Forge v2) · Stage 3 Technical · Status: approved with changes D-22 to D-26 (D-27) · Updated 2026-12-07 · Owner: Michael

# 3 · Technical

Phase 1 only. Based on the code at main 822b10b. Names of new columns, routes, scopes and config keys are proposals until this stage is approved. [VERIFY] marks things to check against docs or a device at build time.

## Architecture

No new process, no new store. Everything is added inside the existing server, SDK, web app and phone app.

```mermaid
flowchart LR
  subgraph Clients
    WEB[Web: Inbox, Notes, Tokens]
    PHONE[Phone: share sheet, Inbox, Notes]
    CLAUDE[Claude on homebox]
  end
  subgraph Forge server
    AUTH[Auth middleware: login JWT or API token + scope]
    NOTE[NoteService: kind, state, url, project, tags]
    TAG[TagService]
    TOK[ApiTokenService]
    SEARCH[SearchService]
    IMP[AutomationImportService]
    SCHED[SchedulerService]
    GH[GitHubService]
    NOTIF[NotificationService]
  end
  DB[(Postgres: notes, tags, api_tokens)]
  REPO[GitHub: mikeyb20/automation outputs/]
  WEB --> AUTH
  PHONE --> AUTH
  CLAUDE -- token in header --> AUTH
  AUTH --> NOTE
  AUTH --> TAG
  AUTH --> TOK
  AUTH --> SEARCH
  NOTE --> DB
  TAG --> DB
  TOK --> DB
  SEARCH --> DB
  SCHED --> IMP
  IMP --> GH
  GH --> REPO
  IMP --> NOTE
  IMP --> NOTIF
```

| Component | New or changed | Home | Covers |
|---|---|---|---|
| NoteService, NoteController | Changed | server/src/services, server/src/api | F-01, F-02, F-04, F-06, F-12 |
| TagService, TagController | New | same | F-03 |
| ProjectService tag code | Changed to use TagService | server/src/services/ProjectService.cpp:57-99, 223-232 | F-03 |
| Public project queries | Changed to read tags through one helper | server/src/api/UserController.cpp:529, 592 | F-03, AC-12, AC-17 |
| ApiTokenService, ApiTokenController | New | server/src/auth, server/src/api | F-08 |
| makeAuthMiddleware | Changed: optional scope argument | server/src/auth/AuthMiddleware.cpp | F-08, F-09 |
| SearchService | Changed: note filters and cursor | server/src/services/SearchService.cpp | F-07 |
| GitHubService | Changed: list tree, fetch file | server/src/services/GitHubService.cpp | F-10 |
| AutomationImportService | New | server/src/services | F-10, F-11 |
| @forge/sdk | Changed: note types, tags api, tokens api | packages/forge-sdk/src | all |
| Web | Changed NotesPage; new Inbox view and Tokens section in Settings | frontend/src | F-02, F-03, F-06, F-08, F-12 |
| Phone | Changed ShareIntentGate and note screens; new Capture and Inbox screens | mobile/src | F-02, F-05, F-12 |

## Stack

No new dependencies on the server. Choices that are not obvious:

| ID | Choice | Tradeoff |
|---|---|---|
| D-02 | All kinds in `notes` | One wide table with a few nullable columns, against five sets of CRUD. Cost: kind-specific rules live in NoteService validation |
| D-16 | Keep the name `notes` in code | UI may say "Notes" and "Inbox"; no rename churn |
| D-03 | One `tags` table, two join tables | Needs a data migration of `project_tags` in the same milestone |
| D-17 | Tokens refused unless the route names a scope | Safe by default. Cost: each token-enabled route is wired on purpose |
| D-18 | Git Trees API for listing | One call lists the folder past 1,000 files. Limit is 100,000 entries or 7 MB with `recursive` (GitHub docs, Git trees) |
| D-19 | No new WebSocket messages | Lists refresh on focus and after each action |
| D-20 | Token secret hashed with SHA-256 (`Crypto::sha256Hex`), no salt or slow hash | The secret is 32 random bytes, so guessing is not the risk; lookup stays one indexed query. Random bytes from libsodium, already linked |
| D-21 | Import state lives on the note row (`external_key`, `external_rev`) | No extra state table; restart-safe (AC-44) |

## Data model / key types

Three migrations: 020, 022 and 023. (021_user_delete_fk_rules.sql, from the guest demo work, took 021 on 2026-12-08.)

**020_note_kinds.sql** (F-01, F-02, F-04, F-10)

| Column on `notes` | Type | Rule |
|---|---|---|
| kind | VARCHAR(16) NOT NULL DEFAULT 'note' | CHECK in note, idea, bookmark, howto, config, report |
| state | VARCHAR(16) NOT NULL DEFAULT 'filed' | CHECK in inbox, filed, archived. Existing rows become filed (AC-01) |
| url | TEXT NULL | Required when kind = bookmark; http or https only; max 2,048 chars |
| source | VARCHAR(64) NULL | 'share', 'web', 'token:{name}', 'automation:{kind}' |
| project_id | INTEGER NULL REFERENCES projects(id) ON DELETE SET NULL | Project must belong to the same owner (checked in NoteService) |
| external_key | VARCHAR(255) NULL | e.g. `automation:outputs/brief-2026-12-07.md` |
| external_rev | VARCHAR(64) NULL | Git blob SHA of the imported file |

Indexes: `(owner_id, state, created_at DESC, id DESC)`; `(owner_id, kind, created_at DESC, id DESC)`; `(project_id)`; unique `(owner_id, external_key) WHERE external_key IS NOT NULL`.

**022_tags.sql** (F-03)

| Table | Columns | Rule |
|---|---|---|
| tags | id, owner_id → users ON DELETE CASCADE, name VARCHAR(64), created_at | Unique `(owner_id, lower(name))` |
| note_tags | note_id → notes ON DELETE CASCADE, tag_id → tags ON DELETE CASCADE | PK (note_id, tag_id) |
| project_tags | Rebuilt as project_id, tag_id | Old rows copied: one `tags` row per (project owner, lower(tag)); first spelling seen wins |

The migration copies, verifies row counts, then drops the old `tag` column. Tags that differ only by case merge; that is the one visible change (R-09).

**023_api_tokens.sql** (F-08)

| Column | Type | Rule |
|---|---|---|
| id | SERIAL | |
| user_id | → users ON DELETE CASCADE | |
| name | VARCHAR(64) | Unique per user |
| token_hash | CHAR(64) UNIQUE | SHA-256 hex of the secret |
| token_prefix | VARCHAR(16) | First characters, shown in the list |
| scopes | TEXT[] NOT NULL | Subset of the scope list below |
| created_at, last_used_at, revoked_at | TIMESTAMPTZ | last_used_at written at most once a minute per token |

Token format: `forge_pat_` followed by 32 random bytes in URL-safe base64.

Request context gains: `tokenId` (0 for a login) and `tokenScopes`.

SDK `Note` gains: `kind`, `state`, `url`, `source`, `projectId`, `tags: string[]`. New SDK types: `Tag`, `ApiToken`, `CreateApiTokenResponse` (the only place the secret appears).

## Interfaces

All under /api/v1. Every list is cursor paginated. Errors go through `SvcResult` and `mapServiceError()`.

| Method and path | Login | Token scope | Notes |
|---|---|---|---|
| GET /notes | yes | notes:read | New query params: `state`, `kind`, `tag` (repeatable, all must match), `project_id`, `include_archived`. Default hides archived |
| GET /notes/:id | yes | notes:read | |
| POST /notes | yes | inbox:write | Body may add `kind`, `url`, `tags`, `project_id`, `state`. With a token: state is forced to inbox, source to `token:{name}`, `project_id` ignored |
| PUT /notes/:id | yes | none | Same new fields |
| DELETE /notes/:id | yes | none | |
| GET /notes/inbox/count | yes | notes:read | For the Home shortcut and nav badge |
| GET /tags | yes | notes:read | Name and use count |
| GET /search | yes | notes:read | With a token, `type` is forced to notes. For type notes: filters as GET /notes, plus `cursor` (rank, id keyset) |
| GET /tokens | yes | none | Own tokens, no secrets |
| POST /tokens | yes | none | Returns the secret once |
| DELETE /tokens/:id | yes | none | Revoke |

Scopes in Phase 1: `notes:read`, `inbox:write`. "none" means a token can never call the route.

Auth rules:
- A bearer value starting with `forge_pat_` is treated as an API token and never tried as a JWT.
- Tokens are read from the Authorization header only. The `?token=` fallback and the WebSocket handshake refuse them (AC-33).
- Bad token tries are counted per client IP with the existing `RateLimiter` (AC-34).

Automation import:
- List: `GET /repos/{owner}/{repo}/git/trees/{branch}?recursive=1`, keep blobs under the configured path whose names match `{kind}-{YYYY-MM-DD}.md` for an enabled kind.
- Fetch: `GET /repos/{owner}/{repo}/contents/{path}?ref={branch}` with the raw media type `application/vnd.github.raw+json`.
- Upsert by `(owner_id, external_key)`; skip when `external_rev` equals the blob SHA.
- Title: first `# ` line, else the file name. `created_at`: the date in the file name at 00:00 America/Toronto [ASSUMED], so reports sort by their day.
- Runs as scheduler job `automation_import`. The handler queues the next run first, like `BackupAlertService.cpp:92-111`, at the next configured check time. The next time is computed in Postgres with `AT TIME ZONE` so daylight saving is handled (the events code already validates zones against `pg_timezone_names`). The last seen tree SHA rides in the job payload, so a quiet check is one request.
- `POST /api/v1/admin/automation/check` (admin login only, no token scope) queues one run now and returns its result (AC-59).
- GitHub credential: the existing `github_api_token` setting, filled from `FORGE_GITHUB_TOKEN` in /etc/forge/forge.env on homebox (D-26). No new token key.

New `server.conf` keys (all optional; empty repo turns the import off):

| Key | Default |
|---|---|
| automation_repo | empty |
| automation_branch | main |
| automation_path | outputs |
| automation_kinds | brief,weekend-brief (D-22) |
| automation_owner_username | empty; set to Michael's admin account on homebox (D-24) |
| automation_backfill_days | 30 |
| automation_check_times | 05:20,07:20,09:20,10:20,12:20 (D-25) |
| automation_timezone | America/Toronto |

Phone share: `ShareIntentGate.tsx` gains a branch for shares with no files. It opens a new Capture screen with the shared text or link and title. Field names on the share object are [VERIFY] against expo-share-intent 5.1.1. Whether a `text/*` intent filter must be added to `mobile/app.json` is [VERIFY] on the A54.

## Non-functional

| ID | Requirement |
|---|---|
| NF-01 | Privacy: every notes, tags and tokens query is filtered by owner. No notes or note_tags join in any /api/v1/public query. Tests assert both (AC-09, AC-13, AC-17) |
| NF-02 | Token secrets never logged, never stored, never in URLs. Logs carry the token id and prefix only |
| NF-03 | Token lookup adds one indexed query per token request and none per login request |
| NF-04 | One scheduled import run spends at most 20 seconds of work, then re-enqueues itself to continue. Check now, which runs inside the request, is held to 3 seconds of work and a 5 second GitHub timeout (D-29). GitHub calls keep the existing 10 second timeout. Reminders are delayed by at most 30 seconds (AC-48) |
| NF-05 | Import is idempotent and restart-safe (AC-42 to AC-44) |
| NF-06 | Import makes one list call per check when nothing changed: 5 scheduled checks a day plus any Check now |
| NF-07 | Offline: with no internet, Forge and all hub features work except the import, which fails quietly and retries (AC-45). No dependency on arc_os |
| NF-08 | Migrations 020, 022 and 023 run forward on the live DB with no manual step and keep every existing note and project tag (AC-01, AC-12). A restore-tested backup exists before deploy |
| NF-09 | SQL is parameterized everywhere, including the tag filter and the kind list |
| NF-10 | New UI uses theme tokens from packages/forge-sdk/src/design/tokens.ts only |

## Error handling and logging
- Services return `SvcResult<T>`; controllers map with `mapServiceError()`. No new throws.
- Bookmark with a bad link, unknown kind or state, project of another owner: bad request. Another user's note: not found.
- Token without the route's scope: forbidden. Unknown or revoked token: unauthorized.
- Import: GitHub 401, 403, 404, 429 and network errors are logged with repo, path and status, the job returns an error so the scheduler retries with backoff, and `last_error` is kept. A file over the body cap is skipped and logged once (AC-46).
- Logger component names: `notes`, `tags`, `tokens`, `automation`.

## Test strategy

| Level | Where | What |
|---|---|---|
| Unit and integration (Catch2) | server/tests, new files per service | NoteService fields and filters; TagService; ApiTokenService; auth middleware with tokens and scopes; import with a fake `HttpGetFn`; public endpoints leak test |
| Migration | server/tests/test_migrations.cpp | 020, 022 and 023 on a schema with old notes and project tags; counts and values kept |
| SDK | packages/forge-sdk | Types, api clients, cursor handling |
| Web | frontend | Inbox triage, filters, token create and revoke |
| Phone | mobile | Share gate branch, Capture screen, Inbox |
| e2e | e2e | One smoke: capture on web, triage, find by tag |
| Device | A54, by hand | AC-24 |

All suites run in the Claude cloud. Baselines today: server 776 cases / 3716 assertions; SDK 380, sdk-react 85, frontend 127, mobile 341 (CLAUDE.md). Each milestone updates the baselines.

## Repo layout and conventions
- Follow CLAUDE.md and the repo skills `http-server-platform` and `implement-chunk`; see `maintainable-change` and `reuse-before-write`.
- One migration file per change, numbered from 020.
- Routes are wired in `server/src/core/AppContext.cpp`. New route groups go in as one block each; splitting that file is logged debt, not part of this work.
- Tag reads go through TagService or one shared SQL helper. No new direct `project_tags` queries.
- The process-spawn helper in `VisualTrackService.cpp` is left alone in Phase 1.

## Feature to component map

| Feature | Components |
|---|---|
| F-01, F-02 | Migration 020, NoteService, NoteController, SDK, web and phone note screens |
| F-03 | Migration 022, TagService, ProjectService, UserController, SDK, web, phone |
| F-04 | Migration 020, NoteService, project pages |
| F-05 | ShareIntentGate, Capture screen, SDK |
| F-06 | QuickNotesWidget, Inbox view |
| F-07 | SearchService, NoteService filters, SDK, web, phone |
| F-08, F-09 | Migration 023, ApiTokenService, auth middleware, Settings, docs page |
| F-10, F-11 | GitHubService, AutomationImportService, SchedulerService registration, NotificationService |
| F-12 | NotesPage, phone note list |
| F-16 | Web: a ReportReader view reusing react-markdown + rehype-sanitize (as `ReadmeViewer.tsx`); phone: react-native-markdown-display, already a dependency; Home cards on both |

## New risks from this stage

| ID | Risk | Mitigation |
|---|---|---|
| R-09 | Project tags that differ only by case merge in migration 022 | Migration test lists merges; check live data before deploy |
| R-10 | Search cursor on rank can repeat or skip rows when notes change between pages | Keyset on (rank, id); accepted for a single user |
| R-12 | The GitHub token expires and briefs stop arriving | Failure is visible to the admin (AC-45); token set to one year; renewal date noted in docs/hosting-homebox.md |
| R-11 | Reports dated by file name sort differently from notes dated by save time | Only reports use the file date; documented in the SDK type |

## Exit checklist
- [x] Every F-xx maps to a component
- [x] Michael approves the design (D-27)
- [x] Q-20 to Q-22 answered
- [x] Q-23 token stored on homebox (2026-12-07)
