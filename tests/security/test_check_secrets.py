#!/usr/bin/env python3
"""Tests for scripts/security/check-secrets.py (no server or root needed):

    python3 -m unittest tests/security/test_check_secrets.py
"""
import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, "scripts", "security", "check-secrets.py")
spec = importlib.util.spec_from_file_location("check_secrets", SCRIPT)
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

# Fake keys built at run time so this file itself never holds one.
ANTHROPIC = "sk-ant-" + "api03-" + "A1b2C3d4" * 10
GITHUB = "gh" + "p_" + "Z9y8X7w6" * 5
REAL_JWT = "f3" * 32


def run_quiet(fn, *args):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        fn(*args)
    return buf.getvalue()


class ScanTests(unittest.TestCase):
    def test_finds_key_patterns_and_masks_them(self):
        hits = cs.scan(f"x = '{ANTHROPIC}'; y={GITHUB}".encode(), None)
        rules = {r for r, _ in hits}
        self.assertIn("anthropic-key", rules)
        self.assertIn("github-token", rules)
        text = cs.describe(hits)
        self.assertNotIn(ANTHROPIC, text)
        self.assertNotIn(GITHUB, text)
        self.assertIn("sk-ant… (", text)

    def test_known_false_positives_are_ignored(self):
        self.assertEqual(cs.scan(b'"token_prefix": "forge_pat_Ab12Cd"', None), [])
        self.assertEqual(cs.scan(b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", None), [])

    def test_expo_identifiers_in_apks_are_not_tokens(self):
        # Strings Expo itself puts in every APK (seen on homebox 2026-12-14).
        names = b"expo_notifications_installation_uuid expo_system_ui_user_interface_style"
        self.assertEqual(cs.scan(names, None), [])
        fake = "expo_" + "Ab3dEf9h" * 5
        self.assertIn("expo-token", {r for r, _ in cs.scan(fake.encode(), None)})

    def test_openai_rule_needs_a_key_shaped_word(self):
        packed = b"mask-shadowOffsetWidthShadowOpacityElevation desk-pluginsRegistryLoadedOnStartup"
        self.assertEqual(cs.scan(packed, None), [])
        bare = b"x sk-sharedvaluesanimatedstylewhichrunsonui"
        self.assertEqual(cs.scan(bare, None), [])
        key = ("sk-" + "proj-" + "Q7wErT9yUi0pAs2dFg4hJk6lZx8cVb1nM3" * 2).encode()
        self.assertIn("openai-key", {r for r, _ in cs.scan(key, None)})

    def test_real_values_are_found_and_never_shown(self):
        s = cs.Secrets()
        s.add("FORGE_JWT_SECRET", REAL_JWT)
        s.add("SHORT", "abc")                 # too short to search for
        s.add("PLACEHOLDER", "${FORGE_X}")    # not a value
        self.assertEqual(list(s.values), ["FORGE_JWT_SECRET"])
        hits = cs.scan(f"config dump {REAL_JWT} end".encode(), s)
        self.assertEqual(hits, [("real value of FORGE_JWT_SECRET", "(value not shown)")])

    def test_log_rules_only_in_logs(self):
        jwt = "ey" + "JhbGciOiJIUzI1NiJ9abcdefgh." + "ey" + "JzdWIiOjF9abcdefgh.sigsigsigsigsig"
        line = f"GET /api/v1/media/4/stream?token={jwt}".encode()
        self.assertEqual(cs.scan(line, None), [])
        rules = {r for r, _ in cs.scan(line, None, logs=True)}
        self.assertTrue({"jwt", "token-in-url"} <= rules)
        self.assertEqual(cs.scan(b"password=${FORGE_DB_PASSWORD}", None, logs=True), [])

    def test_apk_members_are_scanned(self):
        with tempfile.TemporaryDirectory() as d:
            apk = os.path.join(d, "forge-1.apk")
            with zipfile.ZipFile(apk, "w") as z:
                z.writestr("assets/index.android.bundle", f"var k='{ANTHROPIC}'")
                z.writestr("res/a.png", ANTHROPIC)  # media is skipped
            hits = cs.scan_file(apk, None)
            self.assertEqual([r for r, _ in hits], ["anthropic-key in assets/index.android.bundle"])


class BoxTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        self.etc = os.path.join(d, "etc")
        os.makedirs(self.etc)
        self.web = os.path.join(d, "web")
        self.dl = os.path.join(d, "dl")
        self.store = os.path.join(d, "store")
        self.logs = os.path.join(d, "logs")
        for p in (self.web, self.dl, self.store, self.logs):
            os.makedirs(p)
        with open(os.path.join(self.etc, "forge.env"), "w") as fh:
            fh.write(f"FORGE_JWT_SECRET={REAL_JWT}\nFORGE_DB_PASSWORD=db-password-long-enough\n")
        os.chmod(os.path.join(self.etc, "forge.env"), 0o600)
        with open(os.path.join(self.etc, "server.conf"), "w") as fh:
            fh.write(f"jwt_secret=${{FORGE_JWT_SECRET}}\nfrontend_dist_path={self.web}\ndownloads_path={self.dl}\n"
                     f"storage_path={self.store}\nlog_file={self.logs}/server.log\n"
                     "db_connection=host=localhost password=${FORGE_DB_PASSWORD}\n")
        os.chmod(os.path.join(self.etc, "server.conf"), 0o640)
        with open(os.path.join(self.web, "index.html"), "w") as fh:
            fh.write("<html></html>")
        with open(os.path.join(self.logs, "server.log"), "w") as fh:
            fh.write('{"msg":"Request completed","path":"/api/health"}\n')
        cs.counts.update({k: 0 for k in cs.counts})

    def tearDown(self):
        self.tmp.cleanup()

    def box(self):
        s = cs.Secrets()
        s.load(self.etc)
        return run_quiet(cs.check_box, self.etc, s, 1)

    def test_clean_box_passes(self):
        text = self.box()
        self.assertEqual(cs.counts["FAIL"], 0, text)
        self.assertIn("server.conf keeps every secret", text)

    def test_world_readable_env_fails(self):
        os.chmod(os.path.join(self.etc, "forge.env"), 0o644)
        text = self.box()
        self.assertIn("every account on the box can read it", text)
        self.assertGreater(cs.counts["FAIL"], 0)

    def test_secret_in_web_bundle_and_log_fails_without_printing_it(self):
        with open(os.path.join(self.web, "app.js"), "w") as fh:
            fh.write(f"const s='{REAL_JWT}';")
        with open(os.path.join(self.logs, "server.log"), "a") as fh:
            fh.write(f'{{"msg":"x","key":"{ANTHROPIC}"}}\n')
        with open(os.path.join(self.dl, ".env"), "w") as fh:
            fh.write("A=b\n")
        text = self.box()
        self.assertIn("web app: app.js: real value of FORGE_JWT_SECRET", text)
        self.assertIn("anthropic-key", text)
        self.assertIn("key/config file names inside: .env", text)
        self.assertNotIn(REAL_JWT, text)
        self.assertNotIn(ANTHROPIC, text)

    def test_literal_secret_in_server_conf_warns(self):
        with open(os.path.join(self.etc, "server.conf"), "a") as fh:
            fh.write(f"github_api_token={GITHUB}\n")
        text = self.box()
        self.assertIn("literal secrets (github_api_token)", text)
        self.assertNotIn(GITHUB, text)


    def set_totp(self, value, conf_line="totp_key=${FORGE_TOTP_KEY}\n"):
        with open(os.path.join(self.etc, "forge.env"), "a") as fh:
            fh.write(f"FORGE_TOTP_KEY={value}\n")
        with open(os.path.join(self.etc, "server.conf"), "a") as fh:
            fh.write(conf_line)

    def test_totp_key_missing_warns(self):
        text = self.box()
        self.assertIn("FORGE_TOTP_KEY is not in forge.env", text)

    def test_totp_key_set_and_used_passes_without_printing_it(self):
        key = "ab" * 32
        self.set_totp(key)
        text = self.box()
        self.assertIn("PASS  FORGE_TOTP_KEY is set (64 hex) and server.conf uses it", text)
        self.assertNotIn(key, text)

    def test_totp_key_malformed_fails_and_unused_warns(self):
        self.set_totp("ab" * 31)
        text = self.box()
        self.assertIn("not 64 hex characters (62 chars)", text)
        self.assertGreater(cs.counts["FAIL"], 0)
        self.assertNotIn("ab" * 31, text)
        self.tearDown()
        self.setUp()
        self.set_totp("cd" * 32, conf_line="")
        self.assertIn("no totp_key=${FORGE_TOTP_KEY} line", self.box())


class StagedTests(unittest.TestCase):
    def test_pre_commit_refuses_a_key(self):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(["git", "init", "-q", d], check=True)
            with open(os.path.join(d, "ok.txt"), "w") as fh:
                fh.write("hello\n")
            subprocess.run(["git", "-C", d, "add", "ok.txt"], check=True)
            r = subprocess.run([sys.executable, SCRIPT, "--staged", "--repo", d], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            with open(os.path.join(d, "conf.py"), "w") as fh:
                fh.write(f"KEY = '{GITHUB}'\n")
            with open(os.path.join(d, "forge.env"), "w") as fh:
                fh.write("X=1\n")
            subprocess.run(["git", "-C", d, "add", "conf.py", "forge.env"], check=True)
            r = subprocess.run([sys.executable, SCRIPT, "--staged", "--repo", d], capture_output=True, text=True)
            self.assertEqual(r.returncode, 1)
            self.assertIn("conf.py: github-token", r.stderr)
            self.assertIn("forge.env: key/config file name", r.stderr)
            self.assertNotIn(GITHUB, r.stderr)


ADMIN_PREFIXES = cs.load_route_sweep().ADMIN_PREFIXES


class FakeForge(BaseHTTPRequestHandler):
    """Just enough of Forge: SPA fallback, an asset, login/logout, one leaky route on demand."""
    leak = False

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json", headers=()):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = self.path
        authed = self.headers.get("Authorization") == "Bearer acc-token"
        if p == "/":
            return self.send(200, b'<script src="/assets/index-1.js"></script>', "text/html")
        if p == "/assets/index-1.js":
            return self.send(200, b'import("./assets/lazy-2.js")', "text/javascript")
        if p == "/assets/lazy-2.js":
            body = f"const k='{ANTHROPIC}'".encode() if FakeForge.leak else b"const ok=1"
            return self.send(200, body, "text/javascript")
        if p == "/api/health":
            return self.send(200, b'{"status":"ok"}')
        if p.startswith("/api/"):
            if not authed:
                return self.send(401, b'{"error":"unauthorized"}')
            if p.startswith(ADMIN_PREFIXES):
                return self.send(403, b'{"error":"forbidden"}')
            return self.send(200, b'{"items":[],"token":"acc-token"}')
        return self.send(200, b"<html>spa</html>", "text/html")  # SPA fallback

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        if self.path == "/api/v1/auth/login":
            return self.send(200, b'{"access_token":"acc-token","media_token":"m","user":{"role":"guest"}}',
                             headers=[("Set-Cookie", "refresh_token=r; HttpOnly; SameSite=Strict; Path=/api/v1/auth")])
        return self.send(204, b"")


class LiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeForge)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        cs.counts.update({k: 0 for k in cs.counts})

    def test_clean_site_passes(self):
        FakeForge.leak = False
        text = run_quiet(cs.check_live, self.base, "demo", "pw", cs.Secrets(), False)
        self.assertEqual(cs.counts["FAIL"], 0, text)
        self.assertIn("traps", text)
        self.assertIn("admin routes all refused", text)

    def test_key_in_lazy_chunk_fails(self):
        FakeForge.leak = True
        try:
            text = run_quiet(cs.check_live, self.base, None, None, cs.Secrets(), False)
        finally:
            FakeForge.leak = False
        self.assertIn("/assets/lazy-2.js sends anthropic-key", text)
        self.assertNotIn(ANTHROPIC, text)


if __name__ == "__main__":
    unittest.main()
