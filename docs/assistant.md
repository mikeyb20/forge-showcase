# Forge assistant (local LLM, or Claude)

Goal: a small local model on the Forge box helps users navigate Forge and get tasks done. It does not
write long answers. Every request is routed to exactly one **skill** from a registry; explaining is a
skill too (answers from Forge's own docs), not a free-form fallback.

Chosen (2026-11-22): Qwen3-4B-Instruct-2507 (Q4_K_M, 2.5 GB, Apache-2.0) served by llama.cpp's
`llama-server` on the GPU through Vulkan. Ollama with its bundled ROCm runs alongside for comparison.
Forge does not depend on arc_os; giving arc_os this capability is separate, later work.

## Runtime

| Piece | Where | What it does |
| --- | --- | --- |
| Runtime + models | [`scripts/llm.sh`](../scripts/llm.sh) `fetch [name...]` | Pinned llama.cpp Vulkan build into `~/opt/forge-llm`, GGUF models from the script's model table into `/srv/models` (backed up nightly by `forge-mirror.timer`, see [offline.md](offline.md)); all sha256-checked. Then writes the router preset `~/opt/forge-llm/llm-models.ini` (one section per model on disk) |
| Service | [`deploy/assistant/forge-llm.service`](../deploy/assistant/forge-llm.service) | `llama-server` in router mode on `127.0.0.1:8091`: the request's `model` picks the model; each model runs with all layers on the GPU, 8k context, 2 slots; one model in memory at a time |
| Models | `scripts/llm.sh list` | The model table and which are on disk |
| Health | `scripts/llm.sh smoke [url] [name]` | One JSON-schema-constrained skill pick; exits 1 unless it picks `navigate` |
| Benchmark | `scripts/llm.sh bench [ngl] [name]` | `llama-bench`; `ngl=0` for CPU only |

The port is localhost only. Phones and browsers talk to Forge, and only Forge talks to the model.

### Router mode (fix list 24, step 3b)

`forge-llm` runs llama-server without `-m`, with `--models-preset` and `--models-max 1`
(llama.cpp `tools/server/README.md`, "Using multiple models", checked at the pinned tag
`b12633`). Each preset section is a model name; Forge sends that name as `model` (the local
model setting, or a route's own model), and the router starts a child `llama-server` for it,
loading it if needed and unloading the previous one. The default model has
`load-on-startup = true`, so the first request after a restart doesn't wait. A name that isn't
in the preset gets `400 model 'x' not found`, which Forge shows as "The local model "x" isn't on
the model server".

Loading takes seconds (more for bigger models). Forge remembers which model each endpoint
last answered for; when a request names another one, its timeout is at least 90 s instead of
the settings' timeout, and a timeout says the model may still be loading. With one model in
memory, routes that use different local models swap on every switch, so keep the router and
the groups on one local model unless you are comparing them.

Models in the table (approved 2026-12-09): `qwen3-4b-instruct-2507` (default, 2.5 GB),
`qwen3.5-9b` (5.7 GB), `gemma-4-12b-qat` (6.7 GB) and `qwen3-14b` (9.0 GB), all from the
unsloth GGUF repos. The two Qwen thinking models get `reasoning = off` in the preset so a skill
pick doesn't spend tokens thinking. Only one fits in the 12 GB card at a time.

Adding a model: add a row (name, file, URL, sha256, optional preset extras such as
`reasoning=off`) to the table in `llm.sh` (rows in
`~/opt/forge-llm/models.local` work too, for a try-out), `scripts/llm.sh fetch <name>`, then
`sudo systemctl restart forge-llm` so the router reads the new preset. `llm.sh run-single
[name]` still starts the old one-model server for comparison.

Measured on homebox (Ryzen 5 5600X, Radeon RX 6700 XT 12 GB, RADV), Qwen3-4B Q4_K_M:

| Backend | Prompt (pp512) | Generation (tg128) |
| --- | --- | --- |
| Vulkan, all layers on GPU | 1826 t/s | 104 t/s |
| CPU only, 6 threads | 79 t/s | 9.8 t/s |

### Setup (on the Forge box)

First set up `/srv/models` (owned by the Forge user) as in [offline.md](offline.md), Storage on
homebox. To try it before that, set `FORGE_LLM_MODELS` to any writable folder.

```bash
scripts/llm.sh fetch
sudo cp deploy/assistant/forge-llm.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now forge-llm
scripts/llm.sh smoke
```

Moving an existing single-model install to router mode: keep the old unit as
`/etc/systemd/system/forge-llm.service.bak-<date>`, run `scripts/llm.sh preset`, copy the new unit
in, `daemon-reload`, restart `forge-llm`, then `scripts/llm.sh smoke`. Undo: put the `.bak` file
back, `daemon-reload`, restart.

The prebuilt llama.cpp ROCm build needs glibc 2.38 and Pop!_OS 22.04 has 2.35, so ROCm runs
through Ollama's own bundle (ROCm 7.2) with `HSA_OVERRIDE_GFX_VERSION=10.3.0`, because the
6700 XT is gfx1031 and the bundle ships gfx1030 kernels.

## Skill registry (design)

The model never calls Forge's API directly. Each turn it returns one JSON object, constrained by a
JSON schema built from the registry: `{"skill": <enum of skill names>, "args": {...}}`. Forge then:

1. validates `args` against that skill's schema,
2. runs the skill **as the logged-in user** through the same services the REST API uses, so it can
   never do more than the user could,
3. returns a structured result (a page to open, a list, a created item, or an explanation with
   doc links) that the web and phone clients render.

| Tier | Runs | Skills |
| --- | --- | --- |
| Read | right away | help, explain, navigate, search, list_events, list_notes, unread_notifications, recent_files; M-26: play_music, music_control, list_todos, exchange_rate, calculate, todays_brief, project_status, storage_status; fix list 5/6: library_search, open_article, search_notes, set_theme, set_font, widget_data, now_playing, where_is, calculator_open |
| Create | right away | create_note, create_event, mark_notifications_read; M-26: add_todo; *next:* send chat message, event reminders |
| Confirm | only after the user taps Confirm | delete_note, delete_event; M-26: done_todo; *next:* move, share, folder permissions, invites, profile or password edits |
| Out of scope | never | admin actions, uploads |

Help is the fallback skill: a request that fits nothing else lists what the assistant can do.
With `assistant_provider=claude` there is also **answer** (read tier): general questions and
chat, where the model writes the reply itself (`data.kind: "answer"`, `data.text`, at most 4000
characters). The 4B local model doesn't get it, so a local-only setup keeps picking actions.

A Confirm-tier pick returns a pending action with a summary; nothing runs until the user confirms it
in the client.

### M-26 skills (F-31, D-63, AC-159 to AC-187)

Ten more entries in the same registry (`buildAssistantSkills`; the code is in
`server/src/services/assistant/HubSkills.cpp`), 24 in all with every service wired. Each runs
as the caller through the service the matching REST route uses.

| Skill | Args | Tier | Service | What the user gets (`data.kind`) |
| --- | --- | --- | --- | --- |
| `play_music` | `what` track/album/playlist, `query` | Read | `MediaService` (own tracks, own playlists) | `play`: the queue, played by the device's own player; several equal matches: `choices` (up to 5, each with its queue) |
| `music_control` | `action` pause/resume/next | Read | none | `player`: the device's player acts; the server keeps no player state and sends no WebSocket message |
| `list_todos` | none | Read | `TodoService::list` | `todos`: open items oldest first, `stale` marked, `stale`/`fetched_at` for the last known automation list |
| `add_todo` | `text` (1-500) | Create | `TodoService::add` | `todo_added`; for the automation owner `todo_job` (`job_id`), polled via `GET /api/v1/todos/jobs/:id` ("Saving…", then "Saved" or the error) |
| `done_todo` | `text` | Confirm | `TodoService::done` after Confirm | card data `todo_confirm` (the item); several matches: `choices`, each with its own one-time `confirm_token`; then `todo_done` (`reopened` for reusable items) or `todo_job` |
| `exchange_rate` | `from`, `to` (CAD), `amount` (1) | Read | `ExchangeRateService` | `exchange_rate`; non-CAD pairs through CAD; stale cached rate marked; nothing cached: a `pending` rates card that fills itself (fix-list item 18, the Bank is asked on the background worker) |
| `calculate` | `expression`, `angle` rad/deg | Read | none (no server evaluator) | `calculate`: the client evaluates with the `@forge/sdk` `calculate()` entry point (AC-162; complex mode on, the server's angle, lines joined with `;`) and shows expression and answer, or the error kind and message, with Open in Calculator. The tool description names the language's features (lists, matrices, statistics, regressions, sum/deriv/integral/solve, if and comparisons, `;`) in one fixed sentence, not a function list |
| `todays_brief` | none | Read | `NoteService::listNotes` (kind report) | `open_report` (today's, opened in the reader), `report_latest` (link and date), `report_none` |
| `project_status` | `name` (optional) | Read | `AutomationStateService` (owner only), `ProjectService` (own) | `projects`: `focus` (status, maturity, next step, note age) then own Forge projects; `unmatched` with every name to pick |
| `storage_status` | none | Read | the caller's `users` row; admins: `SystemStatsService` + backup timestamp file | `storage`: own used/quota; admins: drive use, last good backup, overdue past 26 h, fixed pointers (Library link, "forge-backup" on the 4 TB drive). Never lists or opens anything in `/srv/library`, `/srv/models`, `/mnt/storage` or backups |

The note skills moved onto note kinds (AC-185, AC-186): `list_notes` takes optional `kind`
and `state` and calls `NoteService::listNotes` with `NoteListFilter` (archived only when
asked for); `create_note` takes an optional `kind` (note, idea, howto, config; default note)
and saves in state `inbox` with server-set source `assistant`. The Assistant routes stay
login only: an API token is refused (403) whatever its scopes (D-17, D-07, AC-187).

**Messages carry no hub text (AC-161).** A reply's `message` is what web and phone send back
as history, so for the M-26 skills it holds only fixed words, counts, dates, public rates and
text the user typed (the skill's own args). Track and playlist names, to-do text, brief text,
project notes and storage figures stay in `data`, which never goes to a model.

Confirm-tier replies may now carry `data` (shown with the card); with several matches a
Confirm-tier skill returns status `done` with `data.kind: "choices"` and one token per choice
(`POST /api/v1/assistant/confirm` with that token runs exactly that item).

### Fix list 5/6 skills (Library, notes search, appearance, widgets, storage map, calculator)

Nine more entries (`server/src/services/assistant/HookupSkills.cpp`). All read tier; the
messages keep the M-26 rule (fixed words, counts and the user's own words; note titles, paths
and weather stay in `data`). Client actions run **once, on the reply that just arrived**: the
web app calls them from `handleReply` after `send`/`confirm`, never while rendering, so a reply
re-rendered from a saved conversation only shows its card or button.

| Skill | Group | Args | Service | What the user gets (`data.kind`) |
| --- | --- | --- | --- | --- |
| `library_search` | library | `query` (≤200), `book`? (≤100, a hint such as "wikipedia") | none: the browser talks to kiwix-serve | `library_search` with `page` `/library?q=…`. Web: no book → that page; a book hint is matched against `libraryApi.books()` (name, prefix, then title) and opens `/library/book/NAME?q=…` |
| `open_article` | library | `title` (≤200), `book`? | none | `open_article` with fallback `page` `/library?q=…`. Web: the named book, else English Wikipedia (maxi, then all, then any; else the first English book), asked `libraryApi.suggest()`; the same-title (else first) article opens in `/library/read/BOOK/PATH`; no article → that book's search, no library → the fallback |
| `search_notes` | notes | `query` (≤100), `kind`? note/idea/bookmark/howto/config/report | `SearchService::search(type=notes)` with `NoteListFilter` (owner-scoped, as `GET /api/v1/search`) | `note_search`: up to 10 `{id, title, kind, url, snippet}`; rows open `/notes/:id`, bookmarks show their URL |
| `set_theme` | appearance | `theme`? (palette name), `mode`? light/dark/system; one required | none | `appearance`. Web: `ThemeContext.setPalette` / `setTheme` (saved exactly as the Settings page saves them) |
| `set_font` | appearance | `font` (font name) | none | `appearance`. Web: `ThemeContext.setFont` |
| `widget_data` | dashboard | `widget` weather/system/rates/backup, `location`? (≤100) | weather: `WeatherService` with the typed place, else the caller's own weather widget's place and units; system: `SystemStatsService` (everyone, as `GET /dashboard/stats`); rates: `ExchangeRateService::peekRates` for the caller's FX widget currencies (else the widget defaults); backup: the backup timestamp file, **admins only** (403 for members, as `storage_status`). Weather and rates read the cache only (fix-list item 18): with nothing cached the reply is `pending: true` with `location`/`units` or `series`, and the card fills itself from the dashboard route (`fillPendingWidget`) | `widget` with `widget` and `weather` / `stats` / `rates` / `backup`, or `pending` |
| `now_playing` | music | none | none: the device's player | `now_playing`. Web: "Playing: Song by Artist", "Paused: …" or "Nothing is playing." under the reply |
| `where_is` | files | `thing` (≤100) | the admin storage map (below) | `storage_map`: the best matches (name, then note, then path words; at most 5) as `{name, path, note}`; no match → every entry the caller may see, `matched: false`. Points only: nothing inside a path is listed or read |
| `calculator_open` | numbers | `mode` scientific/graph, `expressions` (1 to 6 strings, ≤200 each) | none | `calculator_open` with `page` `/calculator?mode=…&expr=…`. Web: opens that URL; the chat card checks each line with the SDK parser and names the ones that fail |

The theme and font enums come from `server/src/services/assistant/AppearanceNames.h`, a copy of
`THEME_NAMES`/`THEMES` and `FONT_NAMES`/`FONTS` in `@forge/sdk` (labels included, so "the copper
one" maps to `m-blachford`). `packages/forge-sdk/src/design/appearanceNames.test.ts` reads the
header and fails when the two drift.

`calculate` now says it answers in chat and that drawing, plotting or opening the Calculator is
`calculator_open`. `navigate` no longer describes the Library (that is the `library` group).

**Calculator handoff.** The handoff travels in the URL, so it works from any page and when the
Calculator is already open (`@forge/sdk` `math/handoff.ts`): `calculatorHandoffRoute()`,
`parseCalculatorHandoff()`, `checkCalculatorHandoff()` (scientific: every `;`-joined statement
must parse; graph: the line must compile as a function-mode entry, free names becoming sliders
as the graph makes them), `applyGraphHandoff()` (new lines on top in function mode, the user's
own non-blank entries after them, the rest dropped past 6) and `applyScientificHandoff()` (each
line run as the newest history entry). The Calculator page applies a handoff once per location
(StrictMode-safe), shows "From the Assistant: N lines added…" with each line that was not added
and why, switches to that mode, remounts the panel so it reads the stored state, and replaces
the URL with `/calculator` so a reload or Back doesn't add the lines again.

### Storage map

Where things live on the server, written down by an admin on `/assistant/settings` (Storage
map table) and stored as a JSON array in `runtime_config` key `assistant_storage_map`
(`server/src/services/assistant/StorageMap.*`). Each entry: `name` (1 to 60 characters, unique
in any case), `path` (absolute, at most 200, no `..`, no control characters or null byte),
`note` (at most 200, optional), `admin_only` (default false). At most 50 entries. `where_is`
itself is an admin-only skill since lane L4 (`Skill::adminOnly`): members' prompts and pick
schemas never name it and the service refuses to run it for them, because server paths are
not for guests. (The `admin_only` entry flag still splits what admins share among themselves.) API:
[api_reference.md](api_reference.md#assistant-storage-map-fix-list-5).

### Folder picker (fix list 25)

Each storage map row has a Browse button when server.conf `storage_browse_roots` lists
approved folders (`server/src/services/assistant/FolderBrowser.*`,
`frontend/src/components/assistant/FolderPicker.tsx`). The picker opens at the row's path
when it sits under an approved folder, otherwise at the list of approved folders; "Use this
folder" fills the path. Admins only.

- **Never a root (lane L4).** `/home`, `/root`, `/etc`, `/proc`, `/sys`, `/dev`, `/boot`,
  `/run`, `/var`, `/usr`, `/bin`, `/sbin`, `/lib`, `/lib64`, `/snap` and anything under them,
  and a whole drive (`/mnt`, `/mnt/<drive>`, `/media`, `/media/<drive>`,
  `/media/<user>/<drive>`), as written or as resolved: such entries are logged and dropped.
  Pick a folder on the drive instead (e.g. `/mnt/storage/library`).
- **Boundary.** The roots come only from server.conf. A path is refused on its text first
  (must be a root or below one, so nothing outside is even looked up), then resolved with
  symlinks and refused again if it lands outside every root. Listings show folder names only:
  no files, no sizes, no dot-folders, no symlinks that point out.
- **Sleeping drives.** The 4 TB drive can take seconds to spin up. The read goes through a
  `Runner`; the first call answers `202 pending` and the page asks again (up to about 15 s,
  showing "Waking the drive…"). Results are kept 10 s. The runner is the shared
  `upstream` BackgroundWorker (fix list 18, key `folders:<path>\n<cursor>`); a full queue
  answers 503 with Retry-After 1. Answers that need no disk (the roots, a bad path or cursor,
  a path outside every root) come back at once without the worker.
- Where each kind of thing lives on homebox: [storage-layout.md](storage-layout.md).

## Server (implemented)

| Piece | Where |
| --- | --- |
| Registry, arg validation, pick schema | `server/src/services/assistant/SkillRegistry.*` |
| v1 skills | `server/src/services/assistant/AssistantSkills.*` |
| Model client | `server/src/services/assistant/LlmClient.*` (OpenAI-compatible, `response_format: json_schema`) |
| Skill groups (routing) | `server/src/services/assistant/SkillGroups.*` |
| Fix list 5/6 skills, storage map | `server/src/services/assistant/HookupSkills.cpp`, `StorageMap.*`, `AppearanceNames.h` |
| Which model answers what | `server/src/services/assistant/ModelRouting.h` |
| LLM settings (admin page), validation, storage | `server/src/services/assistant/LlmSettings.*` |
| Turn handling, routing, confirm tokens | `server/src/services/AssistantService.*` |
| Endpoints | `server/src/api/AssistantController.*` |

Enable with `assistant_enabled=true` in `server.conf` (keys in [server_config.md](server_config.md)).

`POST /api/v1/assistant` (auth) with `{"message", "timezone"?, "now_local"?: "YYYY-MM-DDTHH:MM",
"history"?: [{"role": "user"|"assistant", "content"}]}` (last 6 turns kept) checks the request
and queues it: `202 {"job_id", "poll_after_ms"}` (400 for a bad request, 429 if you already have
two unfinished, 503 if the queue is full). The model call runs on one of two worker threads, so
the server's single event loop never waits seconds for the model. Poll
`GET /api/v1/assistant/jobs/:job_id`: `202 {"status": "pending"}` while the model thinks, then
`200` with the reply below. The skill runs on that first `200` poll, on the event loop (services
and WebSocket state are not thread-safe); later polls return the same reply. Replies are kept for
5 minutes; another user's job id looks missing (404). `assistantApi.ask()` in `@forge/sdk` does
the polling. The reply:

```json
{"status": "done" | "needs_confirmation" | "failed", "skill": "create_note", "tier": "create",
 "message": "Saved the note \"groceries\".", "data": {"kind": "note_created", ...},
 "confirm_token": "...", "expires_in": 300,
 "model": "Claude Opus 5.5", "provider": "claude" | "local", "fell_back": false,
 "request_id": "9f2c..."}
```

`request_id` (32 hex characters) names the request's `assistant_usage` row; the thumbs under a
reply send it to `POST /api/v1/assistant/feedback` (see "Routing" below).

`model` is the label of the model that wrote the reply (from the response's `model` field for
Claude, since a server-side fallback may answer; `assistant_llm_label` for the local model).
`fell_back: true` means the preferred model (Claude) couldn't be used and the local model
answered. Web and phone show `model` as a small muted line under each answer.

`data.kind` tells the client what to render (`navigate`, `explain`, `search`, `events`, `notes`,
`notifications`, `files`, `note_created`, `event_created`, `deleted`, `help`; M-26: `play`,
`player`, `choices`, `todos`, `todo_added`, `todo_confirm`, `todo_done`, `todo_job`,
`exchange_rate`, `calculate`, `open_report`, `report_latest`, `report_none`, `projects`,
`storage`; fix list 5/6: `library_search`, `open_article`, `note_search`, `appearance`,
`widget`, `now_playing`, `storage_map`, `calculator_open`); many carry a `page` to open. The client actions live in `@forge/sdk`
(`api/assistantActions.ts`: `assistantAction`, `assistantChoices`, `assistantCalculate`, `assistantCalculationError`,
`runAssistantPlayerAction`, `waitForTodoJob`); the web Assistant starts a Play button when the
browser refuses to start sound. `failed` is a problem the user can fix ("Several notes match ..."). A model that is down
gives 503 from the poll.

`POST /api/v1/assistant/confirm` with `{"token"}` runs a parked Confirm-tier action. Tokens are
one-time, expire after 5 minutes, and only work for the user who asked; another user's token
looks like a missing one (404).

Prompting notes: schemas are kept in written order (`nlohmann::ordered_json`) so the model writes
`skill` before `args`. With sorted keys it wrote `args` first and the grammar then picked
whichever skill fit those args. Enum choices are spelled out in the skill catalog, and the
prompt carries a 14-day weekday table so the model never does date math.

## Saved conversations

The `/assistant` page keeps separate saved chats per user; the header panel's quick chat is not
saved (it still sends its last 6 turns as `history`). Tables (migration 027):
`assistant_conversations` (`owner_id` → users, cascade; `title` VARCHAR(120), `''` until named;
`created_at`, `updated_at`, `archived`) and `assistant_messages` (`conversation_id` → cascade;
`role` user|assistant; `content`; `reply` JSONB; `request_id`; `created_at`). Code:
`server/src/services/ConversationService.*`, routes in `AssistantController` (API in
[api_reference.md](api_reference.md#saved-assistant-conversations-fix-list-3)).

- **One turn.** `POST /api/v1/assistant` with `conversation_id`: the server checks the owner,
  builds `history` from the last `MAX_HISTORY` (6) stored turns (the client's `history` is
  ignored; failed requests are left out), queues the turn, then stores the user's words and
  bumps `updated_at`. The reply is stored on the event loop when it is produced
  (`AssistantService::setReplySink`), so it is stored once however often the job is polled.
- **Nobody polling.** A conversation turn doesn't wait for its owner's poll: every `submit()`
  and `poll()` (anyone's) first finishes any conversation turn whose model answer is in
  (`settleSavedTurns`), runs its skill as its owner and stores the reply. So switching chats or
  leaving the page loses nothing, and answered turns stop counting against the 2-per-user limit.
  Panel turns (no conversation) still run only when their owner polls.
- **What is stored.** User turns: the words (at most `MAX_MESSAGE`, 500). Assistant turns:
  `content` = the reply's one-line `message`, `reply` = the whole reply object, so the page shows
  the same cards again (lists, choices, calculations, model line, thumbs). Confirm tokens are
  one-time and live in server memory only: every `confirm_token` (top level and in
  `data.choices[]`) and `expires_in` are removed before the row is written, so a stored confirm
  card shows "This request has expired" (`assistantReplyExpired()` in `@forge/sdk`). Errors (model
  down, busy) are stored as `{"status": "error", "message"}` and shown as error bubbles.
  `POST /assistant/confirm` with `conversation_id` stores the confirmed action's outcome too.
- **Titles.** The first user message names an untitled conversation: whitespace collapsed, at
  most 60 characters, cut back to the last word break and ended with "…" when longer. Renaming
  (1 to 120 characters) wins and is never overwritten.
- **Pages.** Conversations: newest `updated_at` first, keyset cursor `updated_at,id`, `q` title
  search. Messages: the newest page first, oldest→newest inside a page, cursor `created_at,id`
  going back.

The web page: `/assistant/c/:id` is one conversation (bookmarkable); `/assistant` opens the most
recent, or starts one when there are none. Above the chat sit a chat picker and New chat (an
empty untitled chat already in the list is reused); fix list 22, layout C, replaced the side list
on 2026-12-09. The picker's drop-down has a search box, rename in place (Enter saves, Escape
cancels), delete after a confirm and "Load more", on every screen width. The left menu has an
Assistant entry for this page; Notes → Reports uses the same picker with Older / Newer.
Shrink returns to the page you came from with the header panel open. The panel's "All chats"
and expand button open `/assistant`. The phone app keeps its single unsaved chat for now.

## Routing (route like MoE)

Every request used to carry every skill (24 of them then, 33 now: the catalog in the system prompt and one
pick-schema branch each), so each new skill made every request longer. With routing on (the
default; `assistant_routing` in server.conf, or the LLM settings page) a turn is two model calls
on the worker thread:

1. **Router.** A short system prompt listing the skill groups (one line each, with the group's
   skill names) plus the conversation; the answer is constrained to `{"group": <enum of group
   names>}`. An unknown group, a missing one or a failed router call falls back to `site`.
2. **The group.** That group's own stable prompt and pick schema, built once at start: the
   group's skills plus `help` (always) and `answer` (Claude routes only), so a mis-routed
   question can still be answered. Forge re-checks the pick against exactly those skills.

Each call gets its own `assistant_usage` row (migration 029, fix-list item 19): `stage =
'router'` with the router's own provider, model, tokens, cost and time (skill empty, `ok` = it
named a known group), then `stage = 'pick'` for the group call. Both carry the routed
`skill_group` and the reply's `request_id`. Before 029 one row held both calls, so the router's
cost showed under the second model's name. Request counts, failures, `by_skill` and thumbs read
`pick` rows only; costs and tokens add every row; `by_model` counts calls per model; `by_group`
has one **Router** line per router model. Adding a skill now grows only its own group's requests.
Routing off sends the full catalog in one call, as before (the row's `skill_group` is then the
picked skill's group).

Groups (`server/src/services/assistant/SkillGroups.cpp`, one table; a skill missing from it
lands in `site`):

| Group | Skills |
| --- | --- |
| `site` | help, explain, answer, navigate, search, unread_notifications, mark_notifications_read |
| `calendar` | list_events, create_event, delete_event |
| `notes` | list_notes, create_note, delete_note, search_notes |
| `files` | recent_files, storage_status, where_is |
| `music` | play_music, music_control, now_playing |
| `todos` | list_todos, add_todo, done_todo |
| `numbers` | calculate, exchange_rate, calculator_open |
| `projects` | todays_brief, project_status |
| `library` | library_search, open_article |
| `appearance` | set_theme, set_font |
| `dashboard` | widget_data |

33 skills with every service wired. A group stays at 7 skills or fewer (a test checks it), and
each new skill keeps a one-line description and a small arg schema, so it only lengthens its
own group's requests. The group descriptions are what the router reads: keep them precise.

The `answer` skill (free text written by the model) is registered always but offered only on
routes whose model is Claude; a local model is kept to picking actions, as before.

### Per-group models

`ModelRouting` (`server/src/services/assistant/ModelRouting.h`) holds a client for the router,
a default client, and an override per group. It is swapped live (a `shared_ptr` under a mutex);
a worker copies it at the start of a job, so a settings change applies from the next request
and never half-way through one. Every Claude client (one per distinct model) shares the one
`SpendLedger`, so the admin/user/total budgets (150/10/200 by default) cover all Claude calls,
router calls included, and each Claude route falls back to the local model as before.

### Answer quality

Every reply has thumbs up/down (web Assistant page and panel). `POST /api/v1/assistant/feedback
{"request_id", "rating": 1 | -1 | 0}` sets `rating` on the caller's own row (0 clears; another
user's id is 404). The usage page's **By task group** table (`by_group` in the summary) shows,
per group and model: requests, failures, average time, cost, 👍 and 👎, so the owner can see
which model size each kind of task needs. Migration 026 adds `skill_group`, `request_id` and
`rating` to `assistant_usage`; the NF-15 roll-up keeps `skill_group` and `rating` (it groups by
them), so the counts survive it.

## LLM settings (admin page `/assistant/settings`)

`GET /api/v1/assistant/settings` and `PUT` (admins only; [api_reference.md](api_reference.md#llm-settings-and-feedback)).
Stored as JSON in `runtime_config` under `assistant_llm_settings`; while nothing is saved,
server.conf's keys are the settings. A save is validated, written, and applied at once (no
restart). The Anthropic API key is never shown or editable here.

| Setting | Range | Default (server.conf) |
| --- | --- | --- |
| `routing` | on/off | `assistant_routing` (true) |
| `default` | `{provider: claude|local, model}`; model empty = the provider's default | `assistant_provider` |
| `router` | same, or null = Claude Haiku 5.5 when the default is Claude, else the default model | null |
| `groups.<group>` | same; left out = the default model | none |
| `local.url` | `http://` or `https://`, ≤ 200 chars; empty = no local model | `assistant_llm_url` |
| `local.model` | ≤ 100 chars, no spaces | `assistant_llm_model` |
| `local.label` | ≤ 60 chars; empty = `<model> (local)` | `assistant_llm_label` |
| `local.timeout_seconds` | 1-300 | `assistant_timeout_seconds` (20) |
| `local.max_tokens` | 16-32000, below context length | `assistant_max_tokens` (256) |
| `local.temperature` | 0-2 | 0 |
| `local.top_p` | 0-1 (sent only below 1) | 1 |
| `local.context_length` | 512-1,000,000 | `assistant_llm_context_length` (4096) |
| `local.system_prompt` | ≤ 2000 chars, put before Forge's own system prompt | empty |
| `local.stop` | ≤ 4 strings of ≤ 32 chars | none |
| `claude.model` | one of the built-in price table (Opus/Sonnet/Haiku 5.5), or `assistant_claude_model` | `assistant_claude_model` |
| `claude.max_tokens` | 16-32000 | `assistant_claude_max_tokens` (4096) |
| `claude.effort` | low, medium, high, xhigh, max | `assistant_claude_effort` (low) |

A per-group local model with another name is sent to the same `local.url` (Ollama serves many
models at one URL; llama-server ignores the name). `context_length` does not change the model
server: llama-server fixes its context at start (`-c`, divided between `--parallel` slots, so
`-c 8192 --parallel 2` is 4096 per request). Forge only uses it to drop the oldest history turns
until the request (estimated at 4 characters a token) plus `max_tokens` fits. Claude has no
temperature/top-p here: this API version rejects them.

### Local models (fix list 24)

Every local model field on the page (the local model, and any route set to Local) is a dropdown
of the installed models, plus "Other…" for a free-text name (an Ollama tag, or a model not
listed). The list comes from `GET /api/v1/assistant/local-models`: the saved endpoint's
`GET /v1/models` merged with the `*.gguf` files at the top of `assistant_models_dir`
(default `/srv/models`). A served id that matches a file (same name, with or without `.gguf`, or
the file's path) is one entry. Each option shows the name, the router-mode status when
llama-server reports one (`loaded`, `unloaded`, ...) or `on disk only`, and the file size.

The endpoint call and the folder scan run on their own background thread with a 60 s cache,
never on the event loop: the route answers at once and says `pending` while it looks; the page
asks again every 0.8 s until the list is in. "Refresh list" forces a new look. If the endpoint
doesn't answer, the folder list is shown on its own and the status line says so.

In llama-server's single-model mode (`-m`) the name a request sends is ignored, so picking a
model here only changes which one answers in router mode (see "Router mode" above). In router
mode the preset names a model's file in `status.args`, so a preset name that differs from the
file name still shows as one entry. The status line names the model that is loaded.

## Claude as the model (`assistant_provider=claude`)

The model is pluggable behind one interface, `LlmClient::completeJson(messages, schema)`, which
returns an `LlmCompletion` (parsed JSON, model label, provider, cost, fell-back flag):

| Client | Where | What |
| --- | --- | --- |
| `HttpLlmClient` | `LlmClient.*` | Any OpenAI-style server: llama-server, Ollama, other open models. Offline. |
| `AnthropicLlmClient` | `AnthropicLlmClient.*` | Claude Messages API over raw HTTPS (libcurl; no C++ SDK), one fresh curl handle per call. |
| `FallbackLlmClient` | `LlmClient.*` | Tries Claude, then the local model when Claude is unusable. |

Forge still works with no network: with `assistant_provider=local` nothing goes to Anthropic, and
with `claude` an unreachable Anthropic falls back to the local model for that turn.

### What each request to Anthropic contains

`POST https://api.anthropic.com/v1/messages` with headers `x-api-key`, `anthropic-version:
2026-10-21`, `anthropic-beta: server-side-fallback-2026-07-01`, `content-type`. The body:

| Field | Content |
| --- | --- |
| `model`, `max_tokens` | `assistant_claude_model`, `assistant_claude_max_tokens` |
| `system` | Fixed part first: Forge's instructions and the skill catalog (skill names, one-line descriptions, enum choices such as page and help-topic names). Then the per-request part: the user's local date and time, timezone, and a 14-day weekday table. Last, the argument guide (one line per skill that takes arguments; see below). |
| `messages` | The user's question, plus up to 6 earlier turns of the same conversation (in this browser or phone for the panel; the stored turns for a saved conversation), the user's own words and the assistant's one-line replies, each cut to 500 characters. |
| `output_config` | `effort` (`assistant_claude_effort`) and `format: json_schema` with the flat pick schema (see below). |
| `fallbacks` | `"default"`: if Claude Opus 5.5 declines, Anthropic retries on its fallback model in the same call. |

Nothing else is sent: no notes, events, file names or contents, search results, chat messages,
other users' data, or Forge config. Skills run in Forge **after** the model picks them, and
their results go only to the user, never back to the model. (A later skill that feeds hub text
such as notes, briefs, projects or calendar into the model must be listed here.)

The M-26 skills add nothing to the request (AC-160): no track or playlist names, to-do text,
brief text, project notes, storage figures or rates. Their arguments are the model's reading of
the question and are matched inside Forge; the catalog lists skill names and fixed enum choices
only. Their reply `message` lines, which come back as history, are kept free of hub text
(above). Today's brief is opened in the reader, never summarised by a model (Q-51). Tested by
capturing every model request with seeded data (`test_assistant_skills.cpp`).

No `thinking` (Opus 5.5 always thinks adaptively; effort controls it), no
`temperature`/`top_p`/`top_k` (400 on this API version), no assistant prefill.

The schema sent is `toClaudePickSchema(pickSchema)`, a flat object: `skill` (an enum of the
skill names) and `args_json` (a string). Anthropic compiles a strict schema into a grammar with
a size cap. The registry's own pick schema (one `anyOf` branch per skill) passed it at 14
skills and failed every request at 24 with 400 "The compiled grammar is too large", so the
grammar Claude gets must not grow with the skills' arguments. The skills' arguments go into
the system prompt instead, as one short line per skill that takes any (`- create_note: title
(string), body (string), kind? (note|idea|howto|config)`; `?` marks an optional one). Forge
parses `args_json` back into `args` (an unparseable or non-object string is a 502 "Claude gave
an unreadable answer") and validates it against the skill's full schema, so required fields,
enums, patterns and limits like `maxLength` are all still enforced. Keep this in mind when
adding skills: each one costs a name in the enum and one guide line, never grammar. When the
skill count grows large, the next step is routing (pick the skill from names alone, then send
only that skill's arguments), not a bigger schema. `toClaudeSchema` still sanitizes any other
schema: unsupported keywords (`minLength`/`maxLength`, `minimum`/`maximum`, `multipleOf`,
array size limits) are dropped and every object gets `additionalProperties: false` and
`required`. The local model is unchanged: it still gets the `anyOf` pick schema. The fixed system text comes first so
the request prefix stays the same between calls (no `cache_control` is set yet: at a few
requests a day the cache would mostly expire before reuse).

The answer is the first `text` block (thinking and `fallback` blocks are skipped).
`stop_reason: refusal` returns 400 "Claude declined (category)" and does **not** fall back;
`max_tokens` returns 502.

### Cost, budgets and usage

Cost per call = `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens` and
`cache_creation_input_tokens` times the prices (USD per million tokens) of the model that
answered: Opus 5.5 4 / 20 / 0.20 / 5, Sonnet 5.5 2 / 10 / 0.10 / 2.50, Haiku 5.5 0.10 / 0.50 /
0.01 / 0.125 (Haiku cache prices are estimates). Refused and cut-off answers are billed too and
are counted.

**Budgets (F-38).** `SpendLedger` keeps this month's Claude spend per user id and in total.
Each admin may spend `assistant_claude_admin_cap_usd` ($150) a month, every other user
`assistant_claude_user_cap_usd` ($10), and all users together never more than
`assistant_claude_total_cap_usd` ($200). The old `assistant_claude_monthly_cap_usd` is read as
the admin amount when the new key is absent. The month is the **Forge server's local month**
(homebox runs on America/Toronto); every budget starts again at 0 the first time the ledger
is touched in a new month.

The worker that is about to call Claude passes the job's user id and role down the client
chain (`LlmCall`). `AnthropicLlmClient` first **reserves** an estimate in the ledger: the
request's size in bytes plus 1000 as input tokens (a token is never shorter than a byte) at the
dearer of the input and cache-write prices, plus `assistant_claude_max_tokens` of output at the
output price. The ledger checks the total ceiling first, then the user's own budget, each
against what is spent, what other calls in flight hold, and this estimate. A refusal is a 503
("This month's Claude budget for everyone is used up" / "Your Claude budget for this month is
used up") and no request is sent, so `FallbackLlmClient` hands the question to the local model
and the reply says which model wrote it. After the call the hold is **settled** to the billed
cost; a call that was not billed (network error, 5xx, key rejected) releases it. Two workers
near a limit therefore can't both get through, and the total can only pass the ceiling if a
reply costs more than its estimate (a server-side fallback to a model dearer than the
configured one).

Workers may not touch the DB, so the event loop writes the ledger to `runtime_config` key
`assistant_claude_spend` after each submit and poll that changed it, as
`{"month": "2026-12", "total_usd": 13.6, "users": {"1": 12.4, "7": 1.2}}`, and loads it at
startup: a restart doesn't reset it. The PR 47 shape `{"month", "spent_usd"}` is read as the
admin's spend (the lowest admin user id) and rewritten in the new shape at the next change.
Holds are in memory only.

**Usage rows (F-32).** Every request that reaches the model chain gets one `assistant_usage`
row per model call (migration 025; two when routed, see "Routing"): time, user, provider, model label, the skill the model picked, input
tokens (all kinds) and output tokens, cost in USD (exactly what the ledger was charged; 0 for
the local model), duration of the model call in ms, and whether it worked (the model answered
with a known skill and valid args). **No question text and no answer text is stored** in
`assistant_usage` (the text of saved conversations is the user's own chat history, in
`assistant_messages`; see "Saved conversations"). A
fallback request is one row for the model that answered last, with the cost of every attempt.
The worker fills the row's numbers; the event loop writes it, at the start of the next
submit or poll from anyone (so a job nobody polls is still recorded) and right away for
`handle()`. Requests refused before the model (bad input, too many in flight) and Confirm
taps have no row. So for any month the rows sum to the ledger, per user and overall (AC-138),
give or take the 6-decimal rounding of `cost_usd`, except spend carried over from a PR 47
record, which has no rows.

Rows older than 400 days are rolled up daily by the scheduler job `assistant_usage_rollup`
(NF-15): one row per local day, provider, model, skill and outcome, with `user_id` NULL,
`requests` = how many and `duration_ms` = their summed duration (`rolled_up` true).

`GET /api/v1/assistant/usage` (any signed-in user) returns their own month:
`{"month", "spent_usd", "budget_usd", "provider", "model", "claude_configured"}`; admins also
get `"total_usd"` and `"ceiling_usd"`. The web Assistant shows it as a footer line ("Claude
Opus 5.5 · $1.20 of $10 this month"; admins add "· everyone $30.00 of $200").

`GET /api/v1/assistant/usage/summary?range=7d|30d|3m|12m` (admins; 403 otherwise) returns
every day of the range (requests, cost, failures) and totals overall and by model, skill and
user. Days are the server's local days. It is a bounded aggregate (at most 366 days, one entry
per model, skill or user), so it has no cursor.

For admins, `/usage` also carries `"requests_today"` and `"requests_month"` (everyone's
requests, server-local day and month; left out if the table can't be read). The dashboard
widget `assistant_usage` (M-25, AC-135) shows them with everyone's spend against the ceiling,
the admin's own spend against their cap, and the model in use; it links to `/assistant/usage`
(AC-136), which draws the summary as spend and requests per day (plain SVG, values also in a
visually hidden table) with range chips (7 days, 30 days, 3 months, 12 months) and the tables
by model, skill and user plus failures and average duration. Both are admins only (AC-137):
Add widget hides `adminOnly` registry entries from members, the page sits behind
`RequireAdmin`, the Assistant header links to it only for admins, and the widget shows "admins
only" instead of calling the server for a member who still has one saved. The server accepts
the widget type for anyone (a saved layout is not re-checked against the role, so a demoted
admin can still save theirs); the data endpoints carry the restriction.

The web Assistant can fill the page: the button at the top left of the small panel opens
`/assistant` with a big multi-line box (Enter sends, Shift+Enter makes a new line), and Shrink
there goes back to the page it came from with the panel open. Both sizes share one
conversation (`AssistantContext`), so nothing is lost when switching.

### Errors and fallback

| Anthropic says | Forge does | Falls back to local |
| --- | --- | --- |
| no key, unknown model without prices, bad effort | 503, no call | yes |
| user's budget or the total ceiling reached (Forge ledger) | 503, no call | yes |
| 401 / 403 | 503 "Claude API key rejected", no retry | yes |
| 429 `enforced_spend_limit_reached` | 503, no retry | yes |
| 429, 529, 5xx, network | one retry after `retry-after` (max 5 s) or 1 s, then 502 | yes |
| 400 | 400, API `error.message` logged (never the key or prompt) | no |
| `refusal` | 400 "Claude declined" | no |

### Live eval

For comparing models, use the skill-accuracy eval: [assistant-eval.md](assistant-eval.md)
(`scripts/assistant_eval.sh`, 89 requests across every group, no skill runs).

`./forge-tests "[assistant_live]"` (hidden; needs the dev DB and `forge-llm`) sends 17 everyday
requests through the real model and services as a throwaway user, and prints PASS/FAIL per
request. Qwen3-4B on Vulkan: 17/17, about 0.3 s per request.

### Known limit

Model calls run on two worker threads, so the event loop never waits for Claude or the local
model. The live eval above covers the local model only; the prompt order changed when Claude
was added (fixed text first, date last), so re-run it after deploying.
