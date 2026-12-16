# Debt

Known code debt that is logged but not scheduled. Each item is small enough for one session. Counts that must not grow are frozen in `debt-limits.txt` (`scripts/debt-ratchet.sh`). The earlier tracker, with its finished phases 1-6a, is [`archive/improvement_plan.md`](archive/improvement_plan.md).

Rechecked on main b23bfdf, 2026-12-14. When you fix one, delete its row in the same PR and lower the ratchet limit if a count fell.

| # | Debt | Where | Now |
|---|---|---|---|
| L1 | Search pages only notes with a cursor; files, messages, users and projects return one capped page | `/api/v1/search` | Open |
| L2 | All route wiring in one file; split registration per area | `server/src/core/AppContext.cpp` | 1,343 lines (was 1,093 on 2026-12-08) |
| L3 | `logActivity` called from a controller (signup, login, profile update); should be a service call | `server/src/api/UserController.cpp` | Open |
| L4 | `throw` left in server code; services should return `SvcResult<T>` | `grep -rw throw server/src` | 51 sites (was 42) |
| L6 | Web Markdown has no GFM tables, so briefs with tables render as text | `frontend/src/components/ui/Markdown.tsx` | Open (no `remark-gfm`) |
| L7 | Tag cursor is a tag id; deleting that tag between pages gives an empty next page | `GET /api/v1/tags` | Open |
| L8 | Assistant `play_music` only matches the caller's own playlists | `HubSkills.cpp` | Open |
| L10 | Add from GitHub is hidden below `md` width | Projects sidebar | Open |
| L11 | Forge to-do changes don't refresh the automation to-do artifact until the next automation run | D-59 (4) | Open, by design for now |
| L13 | Thin tests on rule-holding server files: two-step login, WebSocket, Assistant and Projects controllers (50 to 66% of lines) | `docs/STATUS.md` "Coverage" | Open (found by the C10 test audit) |

L5 (`docs/testing.md` naming old machines) was fixed by the test audit (C10). L9 (one old lint warning) is covered by the ratchet.
