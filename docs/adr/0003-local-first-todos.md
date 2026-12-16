# 0003. Forge owns the to-dos and syncs to the automation repo in batches

Status: accepted, 2026-12-10 (D-98, supersedes D-41). PRs: forge 152, automation 18.

## Context
Michael's to-do list lives in his automation repo (`state/todos.json`), written only by `scripts/todos.py`, and read by his morning briefs. Forge first changed it by running `todos.py` in a clone and pushing to GitHub per change (D-41). Each tick took about 2.5 s, failed when GitHub was down, and two quick changes could race.

## Options
| Option | For | Against |
|---|---|---|
| Keep one push per change | Repo is always the single source | Slow, needs GitHub up, races |
| Forge writes the JSON file directly | Fast | Breaks the automation repo's rule that only `todos.py` writes it |
| **Forge keeps its own copy and sends batches through `todos.py apply`** | Instant in the UI, works offline, the repo rule holds | Two homes for one list: needs op ids, newest-wins per item, and a sync thread |

## Decision
The owner's to-dos live in Forge's database (migration 032). `TodoSyncService` sends changes since the last sync as one batch (`todos.py apply`, each op with an `op_id` and time), then reads the repo back. A change already applied is never applied twice; the newest change per item wins.

## Consequences
- The automation repo's "Forge contract" (its CLAUDE.md) became part of this repo's interface; a change to it is a breaking change there.
- Debt L11: Forge changes don't refresh the automation to-do artifact until the next automation run.
