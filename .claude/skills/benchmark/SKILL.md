---
name: benchmark
description: Run Forge's server performance checks (media streaming, uploads, WebSocket, connections) with scripts/bench.py, compare with docs/benchmarks/ and flag regressions. Use for benchmark, load test or perf check requests.
---

# Skill: Benchmark

A workflow skill for running performance regression checks against the server's hot paths. Tests media streaming, file upload, WebSocket throughput, and connection handling. Records metrics, compares against baselines, and flags regressions. Never modifies source code.

**Trigger:** User says "benchmark", "performance test", "load test", "perf check", "measure throughput", or similar.

---

## Workflow

### Step 1: Select Suite

Determine which benchmark suites to run:

| Suite | What It Tests | Key Metrics |
|-------|--------------|-------------|
| **media** | Range request latency, concurrent streams, throughput | Avg latency ms, MB/s, concurrent stream count |
| **upload** | Small file latency, large file throughput, chunked overhead | Avg latency ms, MB/s, chunked vs single overhead % |
| **websocket** | Connection time, round-trip latency, messages/sec | Connect ms, RTT ms, msg/s |
| **connections** | Request latency distribution, max stable connections, req/s | Avg/p50/p95/p99 ms, max conns, req/s |
| **image_upload_stall** | `/api/health` while ten ~5 MB JPEGs upload (thumbnails) | health max/p99 ms |
| **download_large** | 100 MB file downloaded 5 times | MB/s, server CPU s per download |
| **authed** | `GET /api/v1/users/me` with a token, `ab -k -c 16` | req/s |
| **upstream_stall** | `/api/health` while weather and rates are asked for cold (6 s stub) | health max/p99 ms |
| **github_rss_stall** | `/api/health` while RSS feeds are added, GitHub repos looked up and focus projects read (6 s stub; items 26-28) | health max/p99 ms |
| **all** | All suites above | All metrics |

**Use `scripts/bench.py`** (standard library only). It runs every suite and prints JSON for `docs/benchmarks/`. The shell recipes further down are the old manual way, kept for one-off checks.

```bash
python3 scripts/bench.py --base http://127.0.0.1:18951 --user bench_admin --password 'BenchPassword123!' \
  --suites all --runs 5 --label "<branch or commit>" --out /tmp/result.json
```

- `--suites`: `original` (default: connections, login, login_stall, upload, media, download, websocket), `all`, or a comma list.
- `--runs 5`: median of every number plus min/max of the headline numbers under `spread`. Uploads swing about 20% run to run, so compare medians and keep a change only if it beats the spread.
- Compare against `docs/benchmarks/baseline-round2.json` (main ef2dcd6, all suites, 5 runs). `baseline.json` and `2026-12-09-after-audit.json` are history; never rewrite them.
- Server config for the bench (beyond a normal dev conf): `log_level=info`, `auth_rate_limit_max=100000`, `auth_rate_limit_refill=100000`, `general_rate_limit_max=1000000`, `general_rate_limit_refill=1000000` (the health prober otherwise trips the general limit and uploads get 429), a bootstrap admin, and for `upstream_stall` `weather_forecast_url=http://127.0.0.1:18960/v1/forecast`, `weather_geocode_url=http://127.0.0.1:18960/v1/search`, `fx_valet_url=http://127.0.0.1:18960/valet` (the script serves the slow stub on `--stub-port 18960`). For `github_rss_stall` also `github_api_url=http://127.0.0.1:18960/gh`, `automation_repo=bench/automation` and `automation_owner_username=` the bench user.
- Needs `ab` (apt apache2-utils) for `authed` req/s and `ffmpeg` to make the test JPEG (or pass `--jpeg FILE`). `download_large` reads CPU from `/proc/<pid>/stat` of the single `forge-server` (or `--server-pid`).

If user doesn't specify, default to **all**.

Announce: "**Benchmarking: [suite].** Building Release, preparing test data."

### Step 2: Prepare Environment

1. **Build Release** (ASAN distorts timing):
   ```bash
   cd server/build && cmake -DCMAKE_BUILD_TYPE=Release .. && make -j$(nproc)
   ```

2. **Create test data:**
   ```bash
   # Test files for upload/media benchmarks
   mkdir -p /tmp/forge_bench_data
   dd if=/dev/urandom of=/tmp/forge_bench_data/small.bin bs=1K count=10 2>/dev/null    # 10KB
   dd if=/dev/urandom of=/tmp/forge_bench_data/medium.bin bs=1M count=1 2>/dev/null    # 1MB
   dd if=/dev/urandom of=/tmp/forge_bench_data/large.bin bs=1M count=10 2>/dev/null    # 10MB
   ```

3. **Seed benchmark user** (use `_bench_` prefix):
   ```bash
   HASH=$(python3 -c "
   import ctypes, ctypes.util
   lib = ctypes.util.find_library('sodium')
   sodium = ctypes.CDLL(lib)
   sodium.sodium_init()
   buf = ctypes.create_string_buffer(128)
   sodium.crypto_pwhash_str(buf, b'BenchPassword123!', 17, 3, 268435456)
   print(buf.value.decode())
   ")
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     INSERT INTO users (username, email, password_hash, display_name, role)
     VALUES ('_bench_user', '_bench_user@forge.dev', '$HASH', 'Bench User', 'member')
     ON CONFLICT (username) DO NOTHING;
   "
   ```

4. **Start server on benchmark port:**
   ```bash
   # NOTE: absolute path required for background process; update if project moves
   (cd /home/forge/code/forge/server/build && ./forge-server 18951 > /tmp/forge_bench_server.log 2>&1) &
   BENCH_PID=$!
   # Wait for server
   for i in $(seq 1 10); do
     curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18951/api/health | grep -q 200 && break
     sleep 0.5
   done
   ```

5. **Get auth token:**
   ```bash
   TOKEN=$(curl -s -X POST http://127.0.0.1:18951/api/v1/auth/login \
     -H "Content-Type: application/json" \
     -d '{"username_or_email":"_bench_user","password":"BenchPassword123!"}' \
     | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
   ```

### Step 3: Run Benchmarks

Preferred: `scripts/bench.py` (see Step 1). Use `ab -k` for req/s; the python client tops out near 5,000 req/s.

#### Suite: Media Streaming

```bash
# Upload a test file first
FILE_ID=$(curl -s -X POST http://127.0.0.1:18951/api/v1/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/forge_bench_data/medium.bin" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])")

# Metric 1: Full stream latency (10 iterations)
for i in $(seq 1 10); do
  curl -s -o /dev/null -w "%{time_total}\n" \
    "http://127.0.0.1:18951/api/v1/media/$FILE_ID/stream?token=$TOKEN"
done > /tmp/forge_bench_media_stream.txt

# Metric 2: Range request latency (first 64KB)
for i in $(seq 1 10); do
  curl -s -o /dev/null -w "%{time_total}\n" \
    -H "Range: bytes=0-65535" \
    "http://127.0.0.1:18951/api/v1/media/$FILE_ID/stream?token=$TOKEN"
done > /tmp/forge_bench_media_range.txt

# Metric 3: Concurrent streams (5 parallel)
for i in $(seq 1 5); do
  curl -s -o /dev/null -w "%{time_total}\n" \
    "http://127.0.0.1:18951/api/v1/media/$FILE_ID/stream?token=$TOKEN" &
done
wait
```

#### Suite: Upload

```bash
# Metric 1: Small file upload latency (10 iterations)
for i in $(seq 1 10); do
  curl -s -o /dev/null -w "%{time_total}\n" -X POST \
    http://127.0.0.1:18951/api/v1/files/upload \
    -H "Authorization: Bearer $TOKEN" \
    -F "file=@/tmp/forge_bench_data/small.bin"
done > /tmp/forge_bench_upload_small.txt

# Metric 2: Large file upload throughput
for i in $(seq 1 3); do
  curl -s -o /dev/null -w "%{time_total}\n" -X POST \
    http://127.0.0.1:18951/api/v1/files/upload \
    -H "Authorization: Bearer $TOKEN" \
    -F "file=@/tmp/forge_bench_data/large.bin"
done > /tmp/forge_bench_upload_large.txt
```

#### Suite: WebSocket

```bash
# Use python3 for WebSocket benchmarks (websockets library or raw sockets)
python3 -c "
import asyncio, websockets, time, json

async def bench():
    uri = 'ws://127.0.0.1:18951/ws?token=$TOKEN'
    # Metric 1: Connection time
    t0 = time.monotonic()
    ws = await websockets.connect(uri)
    connect_ms = (time.monotonic() - t0) * 1000
    print(f'connect_ms:{connect_ms:.2f}')

    # Metric 2: Round-trip latency (10 pings)
    rtts = []
    for i in range(10):
        t0 = time.monotonic()
        await ws.ping()
        rtts.append((time.monotonic() - t0) * 1000)
    avg_rtt = sum(rtts) / len(rtts)
    print(f'avg_rtt_ms:{avg_rtt:.2f}')

    await ws.close()

asyncio.run(bench())
" 2>/dev/null || echo "WebSocket benchmark requires 'websockets' Python package"
```

If `websockets` is unavailable, fall back to curl-based timing of the upgrade handshake and note the limitation.

#### Suite: Connections

```bash
# Check if wrk or ab is available
if command -v wrk &>/dev/null; then
  wrk -t2 -c50 -d10s http://127.0.0.1:18951/api/health > /tmp/forge_bench_connections.txt 2>&1
elif command -v ab &>/dev/null; then
  ab -n 1000 -c 50 http://127.0.0.1:18951/api/health > /tmp/forge_bench_connections.txt 2>&1
else
  # Fallback: manual curl timing
  for i in $(seq 1 100); do
    curl -s -o /dev/null -w "%{time_total}\n" http://127.0.0.1:18951/api/health
  done > /tmp/forge_bench_connections.txt
fi
```

### Step 4: Compute Metrics

For each set of timing data, compute:
- **Average** (mean)
- **p50** (median)
- **p95** (95th percentile)
- **p99** (99th percentile)
- **Throughput** (MB/s for transfer benchmarks, req/s for connection benchmarks)

Use python3 or awk for computation:
```bash
python3 -c "
import sys
vals = sorted(float(l) for l in open('/tmp/forge_bench_media_stream.txt') if l.strip())
n = len(vals)
print(f'avg:{sum(vals)/n:.4f}')
print(f'p50:{vals[n//2]:.4f}')
print(f'p95:{vals[int(n*0.95)]:.4f}')
print(f'p99:{vals[int(n*0.99)]:.4f}')
"
```

### Step 5: Compare Against Baseline

1. Check for baseline file: `docs/benchmarks/baseline.json`
2. If baseline exists, compare each metric:

   | Comparison | Result |
   |-----------|--------|
   | Within 10% of baseline | **OK** |
   | 10–25% worse than baseline | **WARN** — possible regression |
   | >25% worse than baseline | **REGRESSION** — flag for investigation |
   | Better than baseline | **IMPROVED** |

3. If no baseline exists, offer to create one from current results:
   ```bash
   mkdir -p docs/benchmarks
   ```
   Write results to `docs/benchmarks/baseline.json` with this schema:
   ```json
   {
     "date": "YYYY-MM-DD",
     "build": "Release",
     "tool": "curl|wrk|ab",
     "suites": {
       "media": { "stream_avg_ms": 45, "stream_p95_ms": 62, "range_avg_ms": 12, "throughput_mbs": 112 },
       "upload": { "small_avg_ms": 8, "large_avg_ms": 320, "throughput_mbs": 31 },
       "websocket": { "connect_ms": 5, "rtt_avg_ms": 2 },
       "connections": { "avg_ms": 3, "p95_ms": 8, "p99_ms": 15, "rps": 4200 }
     }
   }
   ```
   This file should be version-controlled so baselines are tracked across releases.

### Step 6: Cleanup (Non-Negotiable)

**This section runs regardless of any earlier failures.**

```bash
# Kill benchmark server
kill $BENCH_PID 2>/dev/null; sleep 0.5; kill -9 $BENCH_PID 2>/dev/null
lsof -ti:18951 | xargs -r kill -9 2>/dev/null

# Remove test files
rm -rf /tmp/forge_bench_*

# Clean up DB data
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
  DELETE FROM files WHERE uploaded_by IN (SELECT id FROM users WHERE username LIKE '_bench_%');
  DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_bench_%');
  DELETE FROM users WHERE username LIKE '_bench_%';
"
```

### Step 7: Generate Report

```
================================================================
              BENCHMARK REPORT
================================================================
Date: [date]
Build: Release
Server Port: 18951
Tool: curl / wrk / ab
================================================================

 MEDIA STREAMING
 ─────────────────────────────────────────────
 Metric                 Value    Baseline  Status
 ─────────────────────────────────────────────
 Full stream avg        45ms     42ms      OK
 Full stream p95        62ms     58ms      OK
 Range request avg      12ms     11ms      OK
 Concurrent (5) avg     89ms     —         NEW
 Throughput             112MB/s  105MB/s   IMPROVED

 UPLOAD
 ─────────────────────────────────────────────
 Small file avg         8ms      7ms       OK
 Large file avg         320ms    290ms     WARN (+10%)
 Large file throughput  31MB/s   34MB/s    WARN (-9%)

 WEBSOCKET
 ─────────────────────────────────────────────
 Connect time           5ms      4ms       OK
 RTT avg                2ms      2ms       OK

 CONNECTIONS
 ─────────────────────────────────────────────
 Avg latency            3ms      3ms       OK
 p95 latency            8ms      7ms       OK
 p99 latency            15ms     12ms      WARN (+25%)
 Requests/sec           4200     4500      OK

================================================================
 REGRESSIONS: 0    WARNINGS: 3    IMPROVED: 1
================================================================
```

---

## Key Rules

- **NEVER modify source code.** This skill only measures — it does not optimize.
- **ALWAYS build Release.** Debug/ASAN builds distort timing results.
- **ALWAYS cleanup.** Server process, test files, and DB rows must be removed.
- **ALWAYS use port 18951** to avoid conflicts with dev (8080) and test (18923–18933) servers.
- **ALWAYS use `_bench_` prefix** for seeded data.
- **Ignore variations <10%.** Normal variance is not a regression.
- **If wrk/ab unavailable,** fall back to curl timing loops — note the limitation in the report.

---

## Scope Discipline (Non-Negotiable)

- **NEVER modify source files.** Only measure performance.
- **NEVER commit or push.** Only report findings.
- **NEVER leave artifacts behind.** Cleanup runs unconditionally.
- **NEVER run benchmarks against Debug builds.** Results will be misleading.
- **ALWAYS present results with context** — tool used, iteration count, baseline comparison.

---

## Checklist

### Preparation
- [ ] Suite selected (media / upload / websocket / connections / all)
- [ ] Release build completed
- [ ] Test data created
- [ ] Benchmark user seeded with `_bench_` prefix
- [ ] Server started on port 18951
- [ ] Health check confirmed
- [ ] Auth token obtained

### Execution
- [ ] Media streaming benchmarks run (if selected)
- [ ] Upload benchmarks run (if selected)
- [ ] WebSocket benchmarks run (if selected)
- [ ] Connection benchmarks run (if selected)
- [ ] Metrics computed (avg, p50, p95, p99, throughput)

### Comparison
- [ ] Baseline file checked (docs/benchmarks/baseline.json)
- [ ] Each metric compared against baseline
- [ ] Regressions (>25%) flagged
- [ ] Warnings (10–25%) noted

### Cleanup (Non-Negotiable)
- [ ] Server process killed
- [ ] Test files removed (/tmp/forge_bench_*)
- [ ] DB rows deleted (_bench_% prefix)

### Report
- [ ] Structured report generated
- [ ] Regression/warning/improved counts correct
- [ ] Tool and iteration count noted
