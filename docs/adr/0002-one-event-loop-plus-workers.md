# 0002. One event loop; slow work on worker threads

Status: accepted. Written down 2026-12-14 from the December fix rounds (fix list 18, 21, 26-28, 32).

## Context
Every request, including its Postgres queries, runs on one epoll thread. Early features called GitHub, weather, RSS and the LLM from that thread. One slow upstream call froze every user: adding GitHub items while RSS refreshed stalled the server for 15,007 ms (`../benchmarks/2026-12-round2.md`).

## Options
| Option | For | Against |
|---|---|---|
| Thread per connection | Simple blocking code | Memory per thread, locking everywhere, hard to reason about |
| A pool of event-loop threads | Uses all cores | Every service would need to be thread-safe, including the DB pool |
| **One loop + named workers for slow work** | Request code stays single-threaded; slow work can't block it | Callers see "fetching" or a 202 + job id and must poll or refresh |

## Decision
The loop does request work and fast Postgres queries only. Network calls, ffmpeg, LLM calls and image work go to workers (`util/BackgroundWorker`: `upstream`, `images`, `passwords`; plus the scheduler, to-do sync, assistant and visual-track threads). Workers don't touch the database; they fill caches the loop reads. Uploads stream to disk and downloads use `sendfile`, so big files don't hold the loop either.

## Consequences
- Worst stall with all three GitHub/RSS paths running: 15,007 ms to 8.2 ms. Photo-upload stall 183 to 47 ms.
- Argon2 password checks were the last big exception (audit A-18): PR 202 parks the request, hashes on a `passwords` worker and answers back on the loop. Avatar decode is still on the loop.
- A CLAUDE.md rule enforces it: blocking work never runs on the event-loop thread.
