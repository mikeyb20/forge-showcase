# Status

Progress and numbers that change. CLAUDE.md holds only rules and pointers; update this file
instead of adding status there.

## What's live
- Forge runs as `forge.service` on homebox, tailnet only (setup: [`hosting-homebox.md`](hosting-homebox.md)).
  The deployed revision is in `/opt/forge/REVISION` on that box; `scripts/hosting/deploy.sh` installs a new one.
  Deployed now: `v2026.12.15.1` (6d7c8a7, fix rounds 1-5), 2026-12-15. Every deployed version, its commit
  and its tag: [`../CHANGELOG.md`](../CHANGELOG.md).
- Phase 6 launch list: [`spec/05-release.md`](spec/05-release.md). Fixes and additions merged since
  launch: [`fixes/2026-12.md`](fixes/2026-12.md). Open debt: [`debt.md`](debt.md).
- Open fixes and to-dos: [`fixes/open.md`](fixes/open.md); items move into the month file when merged.
  Decisions: [`decisions.md`](decisions.md). Failed or dropped fixes: [`fixes/attempts.md`](fixes/attempts.md).

## CI
- GitHub Actions: all of the last 100 workflow runs never started ("recent account payments have
  failed", checked 2026-12-13). The gate is `scripts/ci.sh` ([`BUILD.md`](BUILD.md)), run in a Claude
  cloud session or on homebox, with its summary pasted into the PR.

## Test baselines
Update these when a PR changes the counts (from the `scripts/ci.sh` output).

| Suite | Count | Recorded |
|---|---|---|
| Server (`forge-tests`) | 1245 cases / 11617 assertions | 2026-12-15, fix rounds 1-5 (`scripts/ci.sh`) |
| forge-sdk | 1263 passed, 2 skipped | 2026-12-15, fix round 2 branch (`scripts/ci.sh`) |
| forge-sdk-react | 127 | 2026-12-14, main 3c015c9 |
| frontend | 744 | 2026-12-15, fix round 2 branch (`scripts/ci.sh`) |
| mobile | 523 | 2026-12-15, fix round 6 lane B, E15 (`scripts/ci.sh`) |

## Coverage
From `scripts/coverage.sh` on main 3c015c9, 2026-12-14 (line coverage). How to read it:
[`testing.md`](testing.md#how-we-know-it-is-enough). Spec traceability:
[`testing/ac-trace.md`](testing/ac-trace.md) (282 ACs: 274 tested, 7 hand checks, 1 retired).

| Suite | Lines | By folder |
|---|---|---|
| Server | 87.3% of 23,365 (functions 94.3%) | auth 94%, util 94%, services 89%, db 89%, core 82%, api 77% |
| forge-sdk | 94.4% of 8,653 | core 97%, ws 97%, math 96%, api 85% |
| forge-sdk-react | 81.6% of 1,123 | |
| frontend | 64.0% of 8,225 | components 65%, pages 65%, deck 59%, adapters 52%, context 33% |
| mobile | 20.6% of 4,952 | state 93%, hooks 17%, screens and components ~0% (by design, see testing.md) |

Weakest server files with real rules in them (under 70%, over 150 lines):
`api/AssistantController.cpp` 50%, `services/assistant/AssistantSkills.cpp` 54%,
`api/ProjectController.cpp` 57%, `api/UserTwoStep.cpp` 60%, `api/DashboardController.cpp` 66%,
`core/WebSocket.cpp` 66%, `services/RSSService.cpp` 68%. Branch coverage (41.5%) is not
tracked: gcc counts every exception edge as a branch.

## Repo metrics baseline (2026-12-13, main 80dfd93)
Re-measure with `python3 scripts/repo-metrics.py --gh`.

| Metric | Value |
|---|---|
| PRs | 177 total, 175 merged (98.9%) |
| PRs per month | 2026-11: 29; 2026-12 (1st to 12th): 146 |
| Fix-PR share (merged titles matching fix/revert/regress/hotfix/repair/follow-up) | 80 of 175 (45.7%); "fix list N" titles inflate it |
| Remote branches | 74: 68 with only merged/closed PRs, 5 with no PR (`scripts/prune-branches.sh` lists them) |
| CLAUDE.md before this cleanup | 2,604 B, plus 20,305 B of SKILL.md files it made every session read |
| Project skills | 19 before, 6 after |

Debt ratchet counts are in `debt-limits.txt` (baseline: main 8f3a754, 2026-12-14).
