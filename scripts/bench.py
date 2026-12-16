#!/usr/bin/env python3
"""Forge benchmark: the numbers in docs/benchmarks/ (see .claude/skills/benchmark).

Standard library only. Runs against a forge-server that is already up (Release build).

    python3 scripts/bench.py --base http://127.0.0.1:18951 \
        --user bench_admin --password 'BenchPassword123!' --label before --out result.json

Suites
  connections   GET /api/health from 16 keep-alive clients: req/s and latency percentiles
  login         POST /auth/login one at a time: latency
  login_stall   /api/health latency measured WHILE logins run (how long the loop freezes)
  upload        single-shot multipart upload, 10 KB x 20 and 10 MB x 3
  media         GET /media/:id/stream of a 1 MB file, full and 64 KB range
  download      GET /files/:id/download of the same file repeated (the browser case:
                sends If-None-Match when the server gave an ETag)
  websocket     time to a 101 upgrade on /ws

Round 2 suites (fix-list item 21, PR 1d; pick them with --suites):
  image_upload_stall  /api/health latency WHILE ten ~5 MB JPEGs upload (thumbnails are made
                      after each upload); needs ffmpeg to make the JPEG, or --jpeg FILE
  download_large      a 100 MB file (chunked upload) downloaded 5 times: MB/s and the
                      server's CPU seconds (from /proc/<pid>/stat; --server-pid, else pgrep)
  authed              GET /api/v1/users/me with a token: req/s from `ab -k -c 16` when ab
                      is installed (else the python client, which tops out near 5,000 req/s)
  upstream_stall      /api/health latency WHILE weather and rates are asked for cold. The
                      script serves a slow stub on --stub-port (answers after --stub-delay s);
                      the server must point weather_forecast_url, weather_geocode_url and
                      fx_valet_url at it (see the benchmark skill). Before fix 18 each cold
                      lookup froze the loop; after it the routes answer 202 at once.
  github_rss_stall    /api/health latency WHILE RSS feeds are added (a new URL each time),
                      GitHub repos are looked up (admin) and focus projects are read, all
                      against the same slow stub. The server must also set
                      github_api_url=http://127.0.0.1:<stub-port>/gh and, for focus projects,
                      automation_repo + automation_owner_username = the bench user (else
                      that asker only sees 503s). Before items 26-28 each of these froze the
                      loop (RSS up to 15 s, GitHub 4-5 s); after them they answer 202 at once.
  project_github_stall
                      /api/health latency WHILE project READMEs and repo stats are read
                      cold (fix list 32), against the same slow stub (github_api_url as for
                      github_rss_stall). Before the fix each cache miss froze the loop.

    --suites all            every suite above (default: the original seven)
    --runs 5                repeat and report the median of every number, plus min/max of the
                            headline numbers under "spread" (uploads swing ~20% run to run)
"""
import argparse
import base64
import copy
import http.client
import http.server
import json
import os
import socket
import re
import shutil
import statistics
import subprocess
import tempfile
import threading
import time
import urllib.parse


def pct(vals, p):
    s = sorted(vals)
    if not s:
        return 0.0
    k = min(len(s) - 1, int(round((p / 100.0) * (len(s) - 1))))
    return s[k]


def summary_ms(vals):
    ms = [v * 1000.0 for v in vals]
    return {
        "n": len(ms),
        "avg_ms": round(statistics.fmean(ms), 3) if ms else 0,
        "p50_ms": round(pct(ms, 50), 3),
        "p95_ms": round(pct(ms, 95), 3),
        "p99_ms": round(pct(ms, 99), 3),
        "max_ms": round(max(ms), 3) if ms else 0,
    }


class Client:
    def __init__(self, base):
        u = urllib.parse.urlparse(base)
        self.host, self.port = u.hostname, u.port or 80
        self.conn = None

    def req(self, method, path, body=None, headers=None):
        for attempt in range(2):
            if self.conn is None:
                self.conn = http.client.HTTPConnection(self.host, self.port, timeout=60)
            try:
                self.conn.request(method, path, body=body, headers=headers or {})
                r = self.conn.getresponse()
                data = r.read()
                if r.getheader("Connection", "").lower() == "close":
                    self.conn.close()
                    self.conn = None
                return r.status, dict((k.lower(), v) for k, v in r.getheaders()), data
            except (ConnectionError, http.client.HTTPException, OSError):
                self.conn = None
                if attempt == 1:
                    raise


def login(c, user, password):
    body = json.dumps({"username_or_email": user, "password": password})
    t0 = time.perf_counter()
    st, _, data = c.req("POST", "/api/v1/auth/login", body, {"Content-Type": "application/json"})
    dt = time.perf_counter() - t0
    if st != 200:
        raise SystemExit(f"login failed: {st} {data[:200]!r}")
    return json.loads(data)["access_token"], dt


def multipart(filename, payload):
    boundary = "forgebench" + os.urandom(8).hex()
    head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n").encode()
    tail = f"\r\n--{boundary}--\r\n".encode()
    return head + payload + tail, f"multipart/form-data; boundary={boundary}"


def suite_connections(base, clients=16, per_client=400):
    lat, lock = [], threading.Lock()

    def worker():
        c = Client(base)
        mine = []
        for _ in range(per_client):
            t0 = time.perf_counter()
            st, _, _ = c.req("GET", "/api/health")
            mine.append(time.perf_counter() - t0)
            assert st == 200, st
        with lock:
            lat.extend(mine)

    t0 = time.perf_counter()
    ts = [threading.Thread(target=worker) for _ in range(clients)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    wall = time.perf_counter() - t0
    out = summary_ms(lat)
    out["clients"] = clients
    out["rps"] = round(len(lat) / wall, 1)
    return out


def suite_login(base, user, password, n=8):
    c = Client(base)
    return summary_ms([login(c, user, password)[1] for _ in range(n)])


def suite_login_stall(base, user, password, logins=5):
    """Health-check latency from a second client while one client logs in repeatedly."""
    done = threading.Event()
    lat = []

    def prober():
        c = Client(base)
        while not done.is_set():
            t0 = time.perf_counter()
            c.req("GET", "/api/health")
            lat.append(time.perf_counter() - t0)
            time.sleep(0.002)

    p = threading.Thread(target=prober)
    p.start()
    time.sleep(0.2)
    c = Client(base)
    for _ in range(logins):
        login(c, user, password)
    done.set()
    p.join()
    return summary_ms(lat)


def suite_upload(base, token):
    c = Client(base)
    auth = {"Authorization": f"Bearer {token}"}
    res = {}
    for name, size, n in (("small", 10 * 1024, 20), ("large", 10 * 1024 * 1024, 3)):
        payload = os.urandom(size)
        times = []
        for i in range(n):
            body, ctype = multipart(f"bench_{name}_{i}_{time.time_ns()}.bin", payload)
            t0 = time.perf_counter()
            st, _, data = c.req("POST", "/api/v1/files/upload", body, {**auth, "Content-Type": ctype})
            times.append(time.perf_counter() - t0)
            assert st in (200, 201), (st, data[:200])
        s = summary_ms(times)
        s["mb_per_s"] = round((size * n / (1024 * 1024)) / sum(times), 2)
        res[name] = s
    return res


def upload_one(base, token, size):
    c = Client(base)
    body, ctype = multipart(f"bench_media_{time.time_ns()}.mp3", os.urandom(size))
    st, _, data = c.req("POST", "/api/v1/files/upload", body,
                        {"Authorization": f"Bearer {token}", "Content-Type": ctype})
    assert st in (200, 201), (st, data[:200])
    return json.loads(data)["id"]


def suite_media(base, token, file_id):
    c = Client(base)
    auth = {"Authorization": f"Bearer {token}"}
    full, rng = [], []
    for _ in range(20):
        t0 = time.perf_counter()
        st, _, _ = c.req("GET", f"/api/v1/media/{file_id}/stream", None, auth)
        full.append(time.perf_counter() - t0)
        t0 = time.perf_counter()
        st2, _, _ = c.req("GET", f"/api/v1/media/{file_id}/stream", None, {**auth, "Range": "bytes=0-65535"})
        rng.append(time.perf_counter() - t0)
    return {"stream_status": st, "range_status": st2, "full": summary_ms(full), "range_64k": summary_ms(rng)}


def suite_download(base, token, file_id, n=20):
    c = Client(base)
    auth = {"Authorization": f"Bearer {token}"}
    etag, times, statuses, bytes_total = None, [], {}, 0
    for _ in range(n):
        h = dict(auth)
        if etag:
            h["If-None-Match"] = etag
        t0 = time.perf_counter()
        st, hdrs, data = c.req("GET", f"/api/v1/files/{file_id}/download", None, h)
        times.append(time.perf_counter() - t0)
        statuses[st] = statuses.get(st, 0) + 1
        bytes_total += len(data)
        etag = hdrs.get("etag", etag)
    out = summary_ms(times)
    out["statuses"] = {str(k): v for k, v in statuses.items()}
    out["bytes_sent"] = bytes_total
    out["etag"] = bool(etag)
    return out


def suite_websocket(base, token, n=20):
    u = urllib.parse.urlparse(base)
    times = []
    for _ in range(n):
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f"GET /ws HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\n"
               f"Sec-WebSocket-Protocol: forge.v1, forge.auth.{token}\r\n"
               "Upgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode()
        t0 = time.perf_counter()
        s = socket.create_connection((u.hostname, u.port), timeout=10)
        s.sendall(req)
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = s.recv(4096)
            if not chunk:
                break
            buf += chunk
        times.append(time.perf_counter() - t0)
        s.close()
        assert buf.startswith(b"HTTP/1.1 101"), buf[:80]
    return summary_ms(times)


class HealthProber:
    """Times GET /api/health from its own connection until stopped (the stall measure)."""

    def __init__(self, base):
        self.base, self.lat, self.done = base, [], threading.Event()
        self.t = threading.Thread(target=self._run)

    def _run(self):
        c = Client(self.base)
        while not self.done.is_set():
            t0 = time.perf_counter()
            c.req("GET", "/api/health")
            self.lat.append(time.perf_counter() - t0)
            time.sleep(0.002)

    def __enter__(self):
        self.t.start()
        time.sleep(0.2)
        return self

    def __exit__(self, *exc):
        self.done.set()
        self.t.join()

    def summary(self):
        return summary_ms(self.lat)


def make_jpeg(path, width=3000, height=2250):
    """A noisy JPEG of about 5 MB (noise keeps it from compressing small)."""
    if not shutil.which("ffmpeg"):
        return False
    r = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        f"nullsrc=s={width}x{height},geq=random(1)*255:128:128",
                        "-frames:v", "1", "-q:v", "2", "-y", path])
    return r.returncode == 0 and os.path.exists(path)


def suite_image_upload_stall(base, token, jpeg=None, n=10):
    tmp = None
    if not jpeg:
        tmp = tempfile.mkdtemp(prefix="forge_bench_")
        jpeg = os.path.join(tmp, "photo.jpg")
        if not make_jpeg(jpeg):
            return {"skipped": "ffmpeg not found; pass --jpeg FILE"}
    with open(jpeg, "rb") as f:
        photo = f.read()
    c = Client(base)
    auth = {"Authorization": f"Bearer {token}"}
    times = []
    with HealthProber(base) as probe:
        for i in range(n):
            # A few random bytes after the JPEG end marker: decoders ignore them, and every
            # upload is a different file.
            payload = photo + os.urandom(16)
            boundary = "forgebench" + os.urandom(8).hex()
            body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
                    f"filename=\"bench_photo_{i}_{time.time_ns()}.jpg\"\r\n"
                    "Content-Type: image/jpeg\r\n\r\n").encode() + payload + \
                f"\r\n--{boundary}--\r\n".encode()
            t0 = time.perf_counter()
            st, _, data = c.req("POST", "/api/v1/files/upload", body,
                                {**auth, "Content-Type": f"multipart/form-data; boundary={boundary}"})
            times.append(time.perf_counter() - t0)
            assert st in (200, 201), (st, data[:200])
        time.sleep(1.0)  # thumbnails made after the last answer still count
    if tmp:
        shutil.rmtree(tmp, ignore_errors=True)
    return {"photo_bytes": len(photo), "uploads": summary_ms(times), "health": probe.summary()}


def server_pid(given):
    if given:
        return given
    try:
        out = subprocess.run(["pgrep", "-x", "forge-server"], capture_output=True, text=True).stdout.split()
    except FileNotFoundError:
        return None
    return int(out[0]) if len(out) == 1 else None


def cpu_seconds(pid):
    if not pid:
        return None
    with open(f"/proc/{pid}/stat") as f:
        fields = f.read().rsplit(")", 1)[1].split()
    # fields[11], fields[12] = utime, stime (fields 14 and 15 of proc(5), counted from 1)
    return (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")


def chunked_upload(base, token, size, name):
    c = Client(base)
    auth = {"Authorization": f"Bearer {token}"}
    st, _, data = c.req("POST", "/api/v1/files/upload/init",
                        json.dumps({"filename": name, "total_size": size,
                                    "mime_type": "application/octet-stream"}),
                        {**auth, "Content-Type": "application/json"})
    assert st == 201, (st, data[:200])
    info = json.loads(data)
    uid, chunk = info["upload_id"], int(info["chunk_size"])
    block = os.urandom(min(chunk, size))
    sent, idx = 0, 0
    while sent < size:
        part = block[: min(chunk, size - sent)]
        st, _, data = c.req("POST", f"/api/v1/files/upload/{uid}/chunk", part,
                            {**auth, "Content-Type": "application/octet-stream", "x-chunk-index": str(idx)})
        assert st == 200, (st, data[:200])
        sent += len(part)
        idx += 1
    st, _, data = c.req("POST", f"/api/v1/files/upload/{uid}/complete", b"", auth)
    assert st == 201, (st, data[:200])
    return json.loads(data)["id"]


def suite_download_large(base, token, pid=None, size=100 * 1024 * 1024, n=5):
    file_id = chunked_upload(base, token, size, f"bench_large_{time.time_ns()}.bin")
    u = urllib.parse.urlparse(base)
    pid = server_pid(pid)
    cpu0 = cpu_seconds(pid)
    times = []
    for _ in range(n):
        conn = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=120)
        t0 = time.perf_counter()
        conn.request("GET", f"/api/v1/files/{file_id}/download", headers={"Authorization": f"Bearer {token}"})
        r = conn.getresponse()
        got = 0
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            got += len(b)
        times.append(time.perf_counter() - t0)
        conn.close()
        assert r.status == 200 and got == size, (r.status, got)
    cpu1 = cpu_seconds(pid)
    out = summary_ms(times)
    out["size_mb"] = size // (1024 * 1024)
    out["mb_per_s"] = round(size * n / (1024 * 1024) / sum(times), 1)
    out["server_cpu_s_per_download"] = round((cpu1 - cpu0) / n, 4) if cpu0 is not None else None
    return out


def suite_authed(base, token, n=20000, clients=16):
    path = "/api/v1/users/me"
    c = Client(base)
    st, _, data = c.req("GET", path, None, {"Authorization": f"Bearer {token}"})
    assert st == 200, (st, data[:200])
    if shutil.which("ab"):
        u = urllib.parse.urlparse(base)
        r = subprocess.run(["ab", "-q", "-k", "-c", str(clients), "-n", str(n),
                            "-H", f"Authorization: Bearer {token}",
                            f"http://{u.hostname}:{u.port}{path}"], capture_output=True, text=True)
        def grab(pattern):
            m = re.search(pattern, r.stdout)
            return float(m.group(1)) if m else None
        return {"tool": "ab -k", "clients": clients, "n": n,
                "rps": grab(r"Requests per second:\s+([\d.]+)"),
                "mean_ms": grab(r"Time per request:\s+([\d.]+) \[ms\] \(mean\)"),
                "failed": grab(r"Failed requests:\s+(\d+)"),
                "non_2xx": grab(r"Non-2xx responses:\s+(\d+)") or 0}
    lat, lock = [], threading.Lock()

    def worker():
        cc, mine = Client(base), []
        for _ in range(n // clients):
            t0 = time.perf_counter()
            cc.req("GET", path, None, {"Authorization": f"Bearer {token}"})
            mine.append(time.perf_counter() - t0)
        with lock:
            lat.extend(mine)
    t0 = time.perf_counter()
    ts = [threading.Thread(target=worker) for _ in range(clients)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    out = summary_ms(lat)
    out["tool"] = "python"
    out["rps"] = round(len(lat) / (time.perf_counter() - t0), 1)
    return out


class _SlowStub(http.server.BaseHTTPRequestHandler):
    delay = 6.0

    def do_GET(self):
        time.sleep(self.delay)
        body = b'{"error":"bench stub"}'
        self.send_response(503)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def _stub_server(stub_port, delay):
    _SlowStub.delay = delay
    try:
        stub = http.server.ThreadingHTTPServer(("127.0.0.1", stub_port), _SlowStub)
    except OSError as e:
        return None, {"skipped": f"stub port {stub_port}: {e}"}
    threading.Thread(target=stub.serve_forever, daemon=True).start()
    return stub, None


def suite_github_rss_stall(base, token, stub_port, delay, seconds=8.0):
    """Fix-list items 26-28: RSS adds, GitHub lookups and focus-project reads vs the loop."""
    stub, skipped = _stub_server(stub_port, delay)
    if skipped:
        return skipped
    auth = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    answers, lock = {}, threading.Lock()
    stop = threading.Event()
    run = f"{os.getpid()}-{time.time_ns()}"

    def asker(kind):
        c, i = Client(base), 0
        while not stop.is_set():
            body, method = None, "GET"
            if kind == "rss_add":
                method = "POST"
                body = json.dumps({"url": f"http://127.0.0.1:{stub_port}/feed-{run}-{i}.xml"}).encode()
                path = "/api/v1/dashboard/rss"
            elif kind == "github":
                path = "/api/v1/admin/github/repo?name=" + urllib.parse.quote(f"bench/repo-{run}-{i}")
            else:
                path = "/api/v1/dashboard/focus-projects"
            try:
                st, _, _ = c.req(method, path, body, auth)
            except Exception:
                st = "error"
            with lock:
                answers[f"{kind}_{st}"] = answers.get(f"{kind}_{st}", 0) + 1
            i += 1
            time.sleep(0.5)

    with HealthProber(base) as probe:
        ts = [threading.Thread(target=asker, args=(k,)) for k in ("rss_add", "github", "focus")]
        for t in ts:
            t.start()
        time.sleep(seconds)
        stop.set()
    for t in ts:
        t.join()
    stub.shutdown()
    stub.server_close()
    out = probe.summary()
    out["stub_delay_s"] = delay
    out["answers"] = answers
    return out


def suite_project_github_stall(base, token, stub_port, delay, seconds=8.0, projects=12):
    """Fix list 32: a project's README and repo stats (cache misses) vs the loop."""
    stub, skipped = _stub_server(stub_port, delay)
    if skipped:
        return skipped
    auth = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    run = f"{os.getpid()}-{time.time_ns()}"
    c = Client(base)
    ids = []
    for i in range(projects):
        st, _, body = c.req("POST", "/api/v1/projects", json.dumps({
            "title": f"bench {run} {i}", "description": "bench",
            "github_url": f"https://github.com/bench/repo-{run}-{i}"}).encode(), auth)
        if st in (200, 201):
            ids.append(json.loads(body)["id"])
    if not ids:
        stub.shutdown()
        stub.server_close()
        return {"skipped": f"could not create projects (HTTP {st})"}
    answers, lock = {}, threading.Lock()
    stop = threading.Event()

    def asker(part):
        cl, i = Client(base), 0
        while not stop.is_set():
            pid = ids[i % len(ids)]
            try:
                st, _, _ = cl.req("GET", f"/api/v1/projects/{pid}/{part}", None, auth)
            except Exception:
                st = "error"
            with lock:
                answers[f"{part}_{st}"] = answers.get(f"{part}_{st}", 0) + 1
            i += 1
            time.sleep(0.5)

    with HealthProber(base) as probe:
        ts = [threading.Thread(target=asker, args=(k,)) for k in ("readme", "github-stats")]
        for t in ts:
            t.start()
        time.sleep(seconds)
        stop.set()
    for t in ts:
        t.join()
    stub.shutdown()
    stub.server_close()
    for pid in ids:
        try:
            c.req("DELETE", f"/api/v1/projects/{pid}", None, auth)
        except Exception:
            pass
    out = probe.summary()
    out["stub_delay_s"] = delay
    out["answers"] = answers
    return out


def suite_upstream_stall(base, token, stub_port, delay, seconds=8.0):
    _SlowStub.delay = delay
    try:
        stub = http.server.ThreadingHTTPServer(("127.0.0.1", stub_port), _SlowStub)
    except OSError as e:
        return {"skipped": f"stub port {stub_port}: {e}"}
    threading.Thread(target=stub.serve_forever, daemon=True).start()
    auth = {"Authorization": f"Bearer {token}"}
    answers, lock = {}, threading.Lock()
    stop = threading.Event()

    def asker(kind):
        c, i = Client(base), 0
        while not stop.is_set():
            if kind == "weather":
                # A new place every time, so every ask is a cache miss.
                path = "/api/v1/dashboard/weather?location=" + urllib.parse.quote(f"Benchville {os.getpid()}-{time.time_ns()}-{i}")
            else:
                path = "/api/v1/dashboard/fx/batch?series=FXUSDCAD,FXEURCAD,FXGBPCAD,FXJPYCAD"
            try:
                st, _, _ = c.req("GET", path, None, auth)
            except Exception:
                st = "error"
            with lock:
                answers[f"{kind}_{st}"] = answers.get(f"{kind}_{st}", 0) + 1
            i += 1
            time.sleep(0.5)

    with HealthProber(base) as probe:
        ts = [threading.Thread(target=asker, args=(k,)) for k in ("weather", "weather", "fx")]
        for t in ts:
            t.start()
        time.sleep(seconds)
        stop.set()
    for t in ts:
        t.join()
    stub.shutdown()
    stub.server_close()
    out = probe.summary()
    out["stub_delay_s"] = delay
    out["answers"] = answers
    return out


ORIGINAL = ["connections", "login", "login_stall", "upload", "media", "download", "websocket"]
ROUND2 = ["image_upload_stall", "download_large", "authed", "upstream_stall", "github_rss_stall",
          "project_github_stall"]
# The numbers --runs reports min/max for, as "suite.path".
HEADLINE = ["connections.rps", "login.avg_ms", "login_stall.max_ms", "upload.small.mb_per_s",
            "upload.large.mb_per_s", "media.full.avg_ms", "download.avg_ms", "websocket.avg_ms",
            "image_upload_stall.health.max_ms", "image_upload_stall.health.p99_ms",
            "download_large.mb_per_s", "download_large.server_cpu_s_per_download",
            "authed.rps", "upstream_stall.max_ms", "upstream_stall.p99_ms",
            "github_rss_stall.max_ms", "github_rss_stall.p99_ms",
            "project_github_stall.max_ms", "project_github_stall.p99_ms"]


def median_tree(trees):
    """Median of every number across runs; other values from the first run."""
    first = trees[0]
    if isinstance(first, dict):
        return {k: median_tree([t.get(k) for t in trees if isinstance(t, dict) and k in t])
                for k in first}
    nums = [t for t in trees if isinstance(t, (int, float)) and not isinstance(t, bool)]
    if nums and len(nums) == len(trees):
        m = statistics.median(nums)
        return round(m, 3) if isinstance(m, float) else m
    return copy.deepcopy(first)


def leaf(tree, path):
    for part in path.split("."):
        if not isinstance(tree, dict) or part not in tree:
            return None
        tree = tree[part]
    return tree if isinstance(tree, (int, float)) else None


def run_suites(a, names, token, media_id):
    s = {}
    for name in names:
        if name == "connections":
            s[name] = suite_connections(a.base)
        elif name == "login":
            s[name] = suite_login(a.base, a.user, a.password)
        elif name == "login_stall":
            s[name] = suite_login_stall(a.base, a.user, a.password)
        elif name == "upload":
            s[name] = suite_upload(a.base, token)
        elif name == "media":
            s[name] = suite_media(a.base, token, media_id)
        elif name == "download":
            s[name] = suite_download(a.base, token, media_id)
        elif name == "websocket":
            s[name] = suite_websocket(a.base, token)
        elif name == "image_upload_stall":
            s[name] = suite_image_upload_stall(a.base, token, a.jpeg)
        elif name == "download_large":
            s[name] = suite_download_large(a.base, token, a.server_pid)
        elif name == "authed":
            s[name] = suite_authed(a.base, token)
        elif name == "upstream_stall":
            s[name] = suite_upstream_stall(a.base, token, a.stub_port, a.stub_delay)
        elif name == "github_rss_stall":
            s[name] = suite_github_rss_stall(a.base, token, a.stub_port, a.stub_delay)
        elif name == "project_github_stall":
            s[name] = suite_project_github_stall(a.base, token, a.stub_port, a.stub_delay)
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:18951")
    ap.add_argument("--user", required=True)
    ap.add_argument("--password", required=True)
    ap.add_argument("--label", default="run")
    ap.add_argument("--out")
    ap.add_argument("--suites", default="original",
                    help="comma list of suite names, or 'original' (the first seven) or 'all'")
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--jpeg", help="photo for image_upload_stall (default: made with ffmpeg)")
    ap.add_argument("--server-pid", type=int, help="forge-server pid for CPU seconds")
    ap.add_argument("--stub-port", type=int, default=18960)
    ap.add_argument("--stub-delay", type=float, default=6.0)
    a = ap.parse_args()
    if a.suites == "original":
        names = ORIGINAL
    elif a.suites == "all":
        names = ORIGINAL + ROUND2
    else:
        names = [n.strip() for n in a.suites.split(",") if n.strip()]
        bad = [n for n in names if n not in ORIGINAL + ROUND2]
        if bad:
            raise SystemExit(f"unknown suite(s): {', '.join(bad)}")

    token, _ = login(Client(a.base), a.user, a.password)  # also upgrades an old hash once
    media_id = upload_one(a.base, token, 1024 * 1024)
    res = {
        "label": a.label,
        "date": time.strftime("%Y-%m-%d"),
        "build": "Release",
        "tool": "scripts/bench.py",
        "runs": a.runs,
        "suites": {},
    }
    runs = []
    for _ in range(max(1, a.runs)):
        # Tokens last 15 minutes; a fresh one per run keeps long --runs sessions valid.
        token, _ = login(Client(a.base), a.user, a.password)
        runs.append(run_suites(a, names, token, media_id))
    res["suites"] = median_tree(runs) if len(runs) > 1 else runs[0]
    if len(runs) > 1:
        spread = {}
        for path in HEADLINE:
            vals = [leaf(r, path) for r in runs]
            vals = [v for v in vals if v is not None]
            if vals:
                spread[path] = {"min": round(min(vals), 3), "max": round(max(vals), 3)}
        res["spread"] = spread
    text = json.dumps(res, indent=2)
    print(text)
    if a.out:
        with open(a.out, "w") as f:
            f.write(text + "\n")


if __name__ == "__main__":
    main()
