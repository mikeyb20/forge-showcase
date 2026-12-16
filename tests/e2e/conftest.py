"""
Forge E2E Test Infrastructure
=============================
Provides ForgeAPI (stateful HTTP client), ForgeDB (psql wrapper),
and session-scoped fixtures for the E2E integration test suite.

All test usernames use the `_e2e_` prefix for namespace isolation.
"""

import json
import os
import secrets
import struct
import subprocess
import time
import zlib

import pytest
import requests


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

E2E_PREFIX = "_e2e_"
DB_PASSWORD = "forge_dev_password"
DB_USER = "forge"
DB_NAME = "forge"
DB_HOST = "localhost"


# ---------------------------------------------------------------------------
# ForgeDB — thin psql subprocess wrapper
# ---------------------------------------------------------------------------

class ForgeDB:
    """Execute SQL via psql subprocess (no psycopg2 dependency)."""

    def _run(self, sql):
        """Run SQL and return raw stdout."""
        result = subprocess.run(
            ["psql", "-h", DB_HOST, "-U", DB_USER, "-d", DB_NAME, "-tAc", sql],
            capture_output=True,
            text=True,
            env={**os.environ, "PGPASSWORD": DB_PASSWORD},
        )
        if result.returncode != 0:
            raise RuntimeError(f"psql error: {result.stderr.strip()}")
        return result.stdout.strip()

    def execute(self, sql):
        """Execute SQL (no return value expected)."""
        self._run(sql)

    def fetch_one(self, sql):
        """Return a single row as a string, or None."""
        out = self._run(sql)
        return out if out else None

    def fetch_all(self, sql):
        """Return all rows as list of strings (pipe-delimited columns)."""
        out = self._run(sql)
        return out.splitlines() if out else []

    def cleanup_test_data(self):
        """Remove all data created by E2E tests (prefix-based)."""
        stmts = [
            f"DELETE FROM activity_log WHERE user_id IN "
            f"(SELECT id FROM users WHERE username LIKE '{E2E_PREFIX}%')",
            f"DELETE FROM files WHERE owner_id IN "
            f"(SELECT id FROM users WHERE username LIKE '{E2E_PREFIX}%')",
            f"DELETE FROM sessions WHERE user_id IN "
            f"(SELECT id FROM users WHERE username LIKE '{E2E_PREFIX}%')",
            f"DELETE FROM invite_codes WHERE created_by IN "
            f"(SELECT id FROM users WHERE username LIKE '{E2E_PREFIX}%') "
            f"OR used_by IN (SELECT id FROM users WHERE username LIKE '{E2E_PREFIX}%')",
            f"DELETE FROM users WHERE username LIKE '{E2E_PREFIX}%'",
        ]
        for sql in stmts:
            try:
                self.execute(sql)
            except RuntimeError:
                pass  # best-effort cleanup


# ---------------------------------------------------------------------------
# ForgeAPI — stateful HTTP client representing a single user
# ---------------------------------------------------------------------------

class ForgeAPI:
    """Wraps requests.Session to interact with the Forge API as one user."""

    def __init__(self, base_url):
        self.base_url = base_url.rstrip("/")
        self.session = requests.Session()
        self.token = None
        self.user = None
        self.user_id = None
        self._refresh_token = None  # manually tracked (Secure cookie over HTTP)

    # -- internal -----------------------------------------------------------

    def _url(self, path):
        return f"{self.base_url}{path}"

    def _headers(self, extra=None):
        h = {}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        if extra:
            h.update(extra)
        return h

    def _extract_refresh_token(self, resp):
        """Extract refresh_token from Set-Cookie header (bypasses Secure flag over HTTP)."""
        for value in resp.headers.get("Set-Cookie", "").split(","):
            value = value.strip()
            if value.startswith("refresh_token="):
                token = value.split(";")[0].split("=", 1)[1]
                if token:  # non-empty means set, empty means cleared
                    self._refresh_token = token
                else:
                    self._refresh_token = None
                break

    def _request(self, method, path, retry_on_429=True, **kwargs):
        """Core request method with optional 429 retry."""
        kwargs.setdefault("headers", {})
        kwargs["headers"].update(self._headers())
        # Inject refresh token cookie manually for auth paths
        if self._refresh_token and "/auth/" in path:
            kwargs["headers"]["Cookie"] = f"refresh_token={self._refresh_token}"
        resp = self.session.request(method, self._url(path), **kwargs)
        self._extract_refresh_token(resp)
        if resp.status_code == 429 and retry_on_429:
            for attempt in range(3):
                time.sleep(1.5 * (attempt + 1))
                resp = self.session.request(method, self._url(path), **kwargs)
                self._extract_refresh_token(resp)
                if resp.status_code != 429:
                    break
        return resp

    def raw(self, method, path, **kwargs):
        """Raw request — no auth header, no retry. For error-path tests."""
        return self.session.request(method, self._url(path), **kwargs)

    # -- auth ---------------------------------------------------------------

    def signup(self, username, email, password, invite_code):
        resp = self._request("POST", "/api/v1/auth/signup", json={
            "username": username,
            "email": email,
            "password": password,
            "invite_code": invite_code,
        })
        if resp.status_code == 200:
            data = resp.json()
            self.token = data["access_token"]
            self.user = data["user"]
            self.user_id = data["user"]["id"]
        return resp

    def login(self, username_or_email, password):
        resp = self._request("POST", "/api/v1/auth/login", json={
            "username_or_email": username_or_email,
            "password": password,
        })
        if resp.status_code == 200:
            data = resp.json()
            self.token = data["access_token"]
            self.user = data["user"]
            self.user_id = data["user"]["id"]
        return resp

    def refresh(self):
        resp = self._request("POST", "/api/v1/auth/refresh")
        if resp.status_code == 200:
            self.token = resp.json()["access_token"]
        return resp

    def logout(self):
        resp = self._request("POST", "/api/v1/auth/logout")
        if resp.status_code == 200:
            self.token = None
            self._refresh_token = None
        return resp

    # -- profile ------------------------------------------------------------

    def get_me(self):
        return self._request("GET", "/api/v1/users/me")

    def update_me(self, **fields):
        return self._request("PUT", "/api/v1/users/me", json=fields)

    def change_password(self, current_password, new_password):
        return self._request("PUT", "/api/v1/users/me/password", json={
            "current_password": current_password,
            "new_password": new_password,
        })

    def get_user(self, user_id):
        return self._request("GET", f"/api/v1/users/{user_id}")

    def get_public_user(self, username):
        return self._request("GET", f"/api/v1/public/users/{username}")

    # -- avatar -------------------------------------------------------------

    def upload_avatar(self, image_bytes, filename="avatar.png", content_type="image/png"):
        return self._request("POST", "/api/v1/users/me/avatar", files={
            "avatar": (filename, image_bytes, content_type),
        })

    def download_avatar(self, avatar_path):
        return self._request("GET", avatar_path)

    # -- activity -----------------------------------------------------------

    def get_my_activity(self, **params):
        return self._request("GET", f"/api/v1/users/{self.user_id}/activity", params=params)

    def get_global_activity(self, **params):
        return self._request("GET", "/api/v1/activity", params=params)

    # -- files --------------------------------------------------------------

    def upload_file(self, file_bytes, filename="test.txt", content_type="text/plain"):
        return self._request("POST", "/api/v1/files/upload", files={
            "file": (filename, file_bytes, content_type),
        })

    def list_files(self, **params):
        return self._request("GET", "/api/v1/files", params=params)

    def get_file(self, file_id):
        return self._request("GET", f"/api/v1/files/{file_id}")

    def download_file(self, file_id):
        return self._request("GET", f"/api/v1/files/{file_id}/download")

    def delete_file(self, file_id):
        return self._request("DELETE", f"/api/v1/files/{file_id}")

    # -- admin --------------------------------------------------------------

    def admin_list_users(self, **params):
        return self._request("GET", "/api/v1/admin/users", params=params)

    def admin_create_invite(self, expires_in_hours=24):
        return self._request("POST", "/api/v1/invites", json={
            "expires_in_hours": expires_in_hours,
        })

    def admin_list_invites(self, **params):
        return self._request("GET", "/api/v1/invites", params=params)

    def admin_delete_invite(self, invite_id):
        return self._request("DELETE", f"/api/v1/invites/{invite_id}")


# ---------------------------------------------------------------------------
# Minimal valid PNG generator
# ---------------------------------------------------------------------------

def _make_png_bytes(width=4, height=4, color=(255, 0, 0)):
    """Generate a minimal valid RGBA PNG image in pure Python."""

    def _chunk(chunk_type, data):
        raw = chunk_type + data
        return struct.pack(">I", len(data)) + raw + struct.pack(">I", zlib.crc32(raw) & 0xFFFFFFFF)

    signature = b"\x89PNG\r\n\x1a\n"
    ihdr_data = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)  # 8-bit RGB
    ihdr = _chunk(b"IHDR", ihdr_data)

    raw_rows = b""
    for _ in range(height):
        raw_rows += b"\x00"  # filter byte: None
        for _ in range(width):
            raw_rows += bytes(color)

    idat = _chunk(b"IDAT", zlib.compress(raw_rows))
    iend = _chunk(b"IEND", b"")

    return signature + ihdr + idat + iend


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture(scope="session")
def base_url():
    return os.environ.get("FORGE_TEST_URL", "http://localhost:8080")


@pytest.fixture(scope="session")
def db():
    return ForgeDB()


@pytest.fixture(scope="session")
def make_png():
    """Returns a callable that produces minimal valid PNG bytes."""
    return _make_png_bytes


@pytest.fixture(scope="session")
def admin_user(base_url, db):
    """Bootstrap an admin user in the DB and return a logged-in ForgeAPI client.

    Creates the admin via direct DB insert (with a pre-hashed password),
    creates an invite code for use by other tests, and cleans up on teardown.
    """
    suffix = secrets.token_hex(4)
    username = f"{E2E_PREFIX}admin_{suffix}"
    email = f"{username}@test.local"
    password = "Admin_Pass_123!"

    # Argon2 hash for the password — we use the server to create this user
    # by first inserting a bootstrap admin, creating an invite, and signing up.
    # Simpler: insert directly with a known bcrypt/argon2 hash.
    # Since the server uses Argon2, we'll bootstrap via SQL + server signup.

    # Step 1: Insert bootstrap admin directly
    # We need a valid Argon2 hash. The simplest approach: insert a raw admin,
    # use them to create an invite, then sign up properly.
    # Actually, let's just insert with a placeholder hash and use the invite flow.

    # Insert admin user directly with role=admin (password won't work for login,
    # but we only need them to create invite codes via DB).
    db.execute(
        f"INSERT INTO users (username, email, password_hash, role) "
        f"VALUES ('{username}', '{email}', 'bootstrap_placeholder', 'admin') "
        f"ON CONFLICT (username) DO NOTHING"
    )

    admin_id = db.fetch_one(f"SELECT id FROM users WHERE username = '{username}'")
    assert admin_id, "Failed to create bootstrap admin"

    # Step 2: Create invite code directly in DB for signing up a real admin
    invite_code = secrets.token_hex(16)
    db.execute(
        f"INSERT INTO invite_codes (code, created_by, expires_at) "
        f"VALUES ('{invite_code}', {admin_id}, NOW() + INTERVAL '1 hour')"
    )

    # Step 3: Sign up a *real* admin user (with valid password hash)
    real_username = f"{E2E_PREFIX}realadmin_{suffix}"
    real_email = f"{real_username}@test.local"

    api = ForgeAPI(base_url)
    resp = api.signup(real_username, real_email, password, invite_code)
    assert resp.status_code == 200, f"Admin signup failed: {resp.text}"

    # Promote to admin
    db.execute(f"UPDATE users SET role = 'admin' WHERE username = '{real_username}'")

    # Re-login to get token with updated role (JWT may cache role)
    resp = api.login(real_username, password)
    assert resp.status_code == 200, f"Admin login failed: {resp.text}"

    api._password = password  # store for tests that need it
    api._bootstrap_username = username  # for cleanup

    yield api

    # Teardown: clean up all E2E test data
    db.cleanup_test_data()


@pytest.fixture
def make_user(base_url, admin_user):
    """Factory fixture: creates a new user and returns a logged-in ForgeAPI client.

    Usage: client = make_user()  or  client = make_user(suffix="bob")
    """
    created = []

    def _factory(suffix=None):
        suffix = suffix or secrets.token_hex(4)
        username = f"{E2E_PREFIX}user_{suffix}"
        email = f"{username}@test.local"
        password = "Test_Pass_123!"

        # Create invite via admin
        resp = admin_user.admin_create_invite(expires_in_hours=1)
        assert resp.status_code == 201, f"Invite creation failed: {resp.text}"
        invite_code = resp.json()["code"]

        api = ForgeAPI(base_url)
        resp = api.signup(username, email, password, invite_code)
        assert resp.status_code == 200, f"User signup failed: {resp.text}"

        api._password = password
        created.append(api)
        return api

    yield _factory


@pytest.fixture
def invite_code(admin_user):
    """Create and return a fresh invite code string."""
    resp = admin_user.admin_create_invite(expires_in_hours=1)
    assert resp.status_code == 201
    return resp.json()["code"]
