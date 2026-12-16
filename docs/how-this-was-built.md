# How Forge was built

Forge was built by Michael directing AI coding agents (Claude Code), not by typing most of the code himself. 485 of the 530 commits on main (2026-12-14) carry a Claude co-author line. This page says plainly who did what, and what stops the code from being only as good as the last prompt.

## Who does what

| Michael | Claude (cloud and local Claude Code sessions) |
|---|---|
| Decides what to build and in what order; every product, security and hosting choice in [`decisions.md`](decisions.md) is his or accepted by him | Writes the code, tests and docs, one feature or fix per session and branch, one PR per session |
| Approves specs, plans and picks; says "go" before anything is built ([`fixes/open.md`](fixes/open.md) is log-only until then) | Proposes options with a recommendation; asks when a choice changes the goal |
| Runs every command on the live box (deploys, migrations, backups, isolation) from paste blocks | Writes those paste blocks and the scripts behind them; never touches the live box directly |
| Tests on his phone (Galaxy A54) and desktop, and reports what's wrong | Runs the full suites, browser smoke, benchmarks and a phone/web pre-test before each deploy |
| Reviews merges (or delegates self-merge under the merge rule, D-56, D-99) | Merges only after the gate passes on latest main, one PR at a time |

## How work flows

1. **Idea or report**: logged as a numbered item in `fixes/open.md`, or as an intake for something bigger.
2. **Spec** for new features, in stages with gates: intake, brief, product (features and acceptance criteria, AC IDs), technical, build plan (milestones sized for one session), release ([`spec/`](spec/)). Fix rounds get a plan doc with lanes instead.
3. **Build** in parallel lanes, one session per lane, each owning its files and a reserved migration number.
4. **Gate**: `scripts/ci.sh` (every suite, fails on skipped DB tests), debt ratchet, lint, browser smoke; numbers pasted in the PR. GitHub Actions can't run on the account (A-02), so the gate is a script.
5. **Record**: decisions in `decisions.md`, shipped items in `fixes/2026-12.md`, failures in `fixes/attempts.md`, versions in `../CHANGELOG.md`.
6. **Deploy** by Michael with `deploy.sh`, then a phone and web check against a test guide.

## What keeps quality up

| Control | What it catches | Where |
|---|---|---|
| Tests named after AC IDs | A promised behaviour that silently stopped working | `server/tests/`, `*.test.ts` |
| Merge gate on latest main | Two green PRs that break main together (A-05) | `scripts/ci.sh`, D-99 |
| Debt ratchet | Slow slide: more casts, more TODOs, bigger files | `debt-limits.txt` |
| Benchmarks before and after | "Faster" fixes that aren't (A-07) | `scripts/bench.py`, `benchmarks/` |
| Security audit, fuzzing, route sweep | Holes no single PR shows (stored XSS chain) | `security/`, `postmortems/` |
| Attempts log | Retrying a fix that already failed | `fixes/attempts.md` |
| Decisions log | Agents re-deciding settled questions | `decisions.md` |

## What went wrong with this way of working

- Two sessions built the same calculator feature in parallel (A-08). Now one owner per item.
- Two sessions handed out the same spec IDs on one day (A-04). Now one spec owner.
- A lane's PR passed its own checks and broke main's build (A-05). Now the merge rule.
- Agents trusted remembered facts that had changed; the docs now carry dates and "checked on" commits, and this cleanup moved chat-only decisions into the repo.

## What Michael can explain without the agent

The learning guide "How Forge works" (19 chapters, kept outside the repo) walks every system from the code, with self-check questions. [`../ARCHITECTURE.md`](../ARCHITECTURE.md), the [ADRs](adr/) and the [postmortems](postmortems/) are the short versions of the same understanding.
