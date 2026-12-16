-- Fix-list item 21 (round 2, step 1i): the file list (GET /api/v1/files, newest first, keyset
-- paged) read every file the owner has and sorted them to return 50. With 1,000 files per
-- owner that was 0.96 ms per page against 0.06 ms with this index (EXPLAIN in
-- docs/benchmarks/2026-12-queries.md), and it grows with the library.
CREATE INDEX IF NOT EXISTS idx_files_owner_created ON files(owner_id, created_at DESC, id DESC);
