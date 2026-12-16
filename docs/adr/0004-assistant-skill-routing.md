# 0004. The Assistant picks one skill group before answering

Status: accepted, 2026-12-08 (D-94). PRs 107, 113. Incident: [`../postmortems/2026-12-08-assistant-launch.md`](../postmortems/2026-12-08-assistant-launch.md).

## Context
The Assistant answers with structured output: the model picks a skill and fills its arguments. At launch all 24 skills went into one strict JSON schema, which went over the API's grammar size limit, and the Assistant stopped answering. Every new skill also made every request bigger and dearer.

## Options
| Option | For | Against |
|---|---|---|
| One big schema | One call | Hits the limit; cost grows with every skill |
| Flat pick schema (skill name + loose arguments) | Small schema | Weaker argument checking; still sends every description (PR 107, the quick fix) |
| **Router call picks a group, second call gets only that group's skills** | Request size stays flat as skills grow; a cheap model can route | Two calls; a wrong route gives a wrong answer |

## Decision
Skills are grouped (music, notes, calendar, files, library, numbers, appearance, dashboard, ...). A router call (Claude Haiku by default when Claude is the main model) picks the group; the answering call sees only that group. Settings per group choose the model, so a small local model can serve the groups it handles well (`../assistant-eval.md`).

## Consequences
- Standing rule for new skills: add context only through a group, never to every request.
- Router cost is booked under its own model (migration 029).
- Accuracy is measured by an 89-request eval per model, not by feel.
