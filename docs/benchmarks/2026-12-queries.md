# Busiest queries, round 2 step 1i (2026-12-09)

How: a fresh database (`forge_q`) migrated by forge-server, seeded with 10 users, 200 folders,
10,000 files (1,000 per user), 5,000 notes and 50,000 chat messages in 20 channels (everyone in
every channel), `pg_stat_statements` on. Traffic: every user logs in three times and opens 25 list
and search pages (files, folders, tracks, chat, notes, images, search, dashboard, to-dos...), five
channels' message pages each, and adds five notes; then one full `scripts/bench.py` run. Release
build, Postgres 16, the same 4 vCPU cloud container as the benchmarks. Seed script and traffic
mix: kept with the benchmark notes, not in the repo (they only make sense with this data set).

## Top queries by total time (after the server's startup read-mark backfill)

| # | Query (shortened) | Calls | Mean |
|---:|---|---:|---:|
| 1 | Chat message page (messages + attachment + sender join) | 300 | 0.25 ms |
| 2 | Chat channel list for a member (`CHANNEL_WITH_METADATA_SELECT`, member) | 60 | 0.87 ms |
| 3 | File list `SELECT * FROM files WHERE owner_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2` | 60 | 0.78 ms |
| 4 | `INSERT INTO notes ...` | 150 | 0.22 ms |
| 5 | Notes list (with tags) | 60 | 0.54 ms |
| 6 | Music tracks (files + media_metadata) | 30 | 0.64 ms |
| 7 | Public channel list | 30 | 0.44 ms |
| 8 | `UPDATE users SET last_active` | 30 | 0.41 ms |
| 9 | Channel membership check | 300 | 0.02 ms |
| 10 | Note by id (with tags) | 60 | 0.10 ms |

`SELECT * FROM users WHERE id = $1` (`GET /users/me`) led by call count in the bench run (20,031
calls, 0.007 ms each), so its cost was parsing and planning, not running: step 1h prepares it.

## EXPLAIN (ANALYZE, BUFFERS) findings

**File list: index added (migration 030).** The plan read all of the owner's files and sorted them
to return 51:

    Limit -> Sort (top-N heapsort) -> Bitmap Heap Scan on files (rows=1035) -> Bitmap Index Scan on idx_files_owner
    Execution Time: 0.955 ms, shared hit=271

With `idx_files_owner_created ON files(owner_id, created_at DESC, id DESC)`:

    Limit -> Index Scan using idx_files_owner_created (rows=51)
    Execution Time: 0.058 ms, shared hit=7

The old cost grows with the number of files an owner has; the new one doesn't.

**Chat unread counts: no index needed while read marks exist.** Before the server had backfilled
read marks (`message_reads`), the channel list took 161 ms: each channel's unread count walked the
messages primary key from id 0 and filtered out the other channels' rows (47,750 removed per
channel). A covering partial index `messages(channel_id, id) INCLUDE (sender_id) WHERE deleted_at
IS NULL` brought one count from 8.4 ms to 0.7 ms. But ChatService backfills a read mark for every
member at startup and the scan then starts at that mark, so with real marks the whole list took
0.87 ms without the index. Not added; worth adding if a way appears for a member to have no read
mark in a large channel.

**Everything else** ran under 1 ms on this data set with index scans; no other large table was read
in full.
