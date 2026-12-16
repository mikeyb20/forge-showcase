"""
Error Boundaries
================
Missing auth, bad inputs, path traversal, rate limiting.
"""

import time

import pytest
import requests

from conftest import ForgeAPI


class TestMissingAuth:
    """All protected endpoints should return 401 without a valid token."""

    PROTECTED_ENDPOINTS = [
        ("GET", "/api/v1/users/me"),
        ("PUT", "/api/v1/users/me"),
        ("PUT", "/api/v1/users/me/password"),
        ("POST", "/api/v1/users/me/avatar"),
        ("POST", "/api/v1/auth/logout"),
        ("GET", "/api/v1/users/1/activity"),
        ("GET", "/api/v1/activity"),
        ("POST", "/api/v1/files/upload"),
        ("GET", "/api/v1/files"),
        ("GET", "/api/v1/files/1"),
        ("GET", "/api/v1/files/1/download"),
        ("DELETE", "/api/v1/files/1"),
        ("GET", "/api/v1/admin/users"),
        ("POST", "/api/v1/invites"),
        ("GET", "/api/v1/invites"),
        ("DELETE", "/api/v1/invites/1"),
    ]

    @pytest.mark.parametrize("method,path", PROTECTED_ENDPOINTS,
                             ids=[f"{m} {p}" for m, p in PROTECTED_ENDPOINTS])
    def test_no_auth_returns_401(self, base_url, method, path):
        resp = requests.request(method, f"{base_url}{path}", timeout=5)
        assert resp.status_code == 401, f"{method} {path} returned {resp.status_code}"


class TestBadInputs:
    """Validation errors on malformed requests."""

    def test_signup_missing_fields(self, base_url):
        api = ForgeAPI(base_url)
        # Missing all required fields
        resp = api._request("POST", "/api/v1/auth/signup", json={})
        assert resp.status_code == 400

    def test_signup_short_password(self, base_url, invite_code):
        api = ForgeAPI(base_url)
        resp = api._request("POST", "/api/v1/auth/signup", json={
            "username": "_e2e_shortpw",
            "email": "_e2e_shortpw@test.local",
            "password": "short",
            "invite_code": invite_code,
        })
        assert resp.status_code == 400

    def test_signup_invalid_username(self, base_url, invite_code):
        api = ForgeAPI(base_url)
        resp = api._request("POST", "/api/v1/auth/signup", json={
            "username": "ab",  # too short (min 3)
            "email": "_e2e_badname@test.local",
            "password": "Valid_Pass_123!",
            "invite_code": invite_code,
        })
        assert resp.status_code == 400

    def test_signup_duplicate_username(self, make_user, base_url, invite_code):
        user = make_user(suffix="dupecheck")
        api = ForgeAPI(base_url)
        resp = api._request("POST", "/api/v1/auth/signup", json={
            "username": user.user["username"],
            "email": "_e2e_dupeuser2@test.local",
            "password": "Valid_Pass_123!",
            "invite_code": invite_code,
        })
        assert resp.status_code == 409

    def test_signup_invalid_invite(self, base_url):
        api = ForgeAPI(base_url)
        resp = api._request("POST", "/api/v1/auth/signup", json={
            "username": "_e2e_badinvite",
            "email": "_e2e_badinvite@test.local",
            "password": "Valid_Pass_123!",
            "invite_code": "0000000000000000aaaaaaaaaaaaaaaa",
        })
        assert resp.status_code == 400

    def test_login_wrong_password(self, make_user):
        user = make_user(suffix="wronglogin")
        username = user.user["username"]
        user.logout()

        resp = user.login(username, "totally_wrong_password_here")
        assert resp.status_code == 401

    def test_login_nonexistent_user(self, base_url):
        api = ForgeAPI(base_url)
        resp = api.login("_e2e_nonexistent_user_xyz", "SomePassword123!")
        assert resp.status_code == 401

    def test_profile_update_invalid_theme(self, make_user):
        user = make_user(suffix="badtheme")
        resp = user.update_me(theme_pref="neon")
        assert resp.status_code == 400

    def test_password_change_wrong_current(self, make_user):
        user = make_user(suffix="wrongcurr")
        resp = user.change_password("wrong_current_password", "New_Valid_Pass_123!")
        assert resp.status_code == 400


class TestPathTraversal:
    """Path traversal attempts on avatar endpoints."""

    def test_avatar_path_traversal_encoded(self, base_url):
        resp = requests.get(
            f"{base_url}/storage/avatars/..%2F..%2Fetc%2Fpasswd",
            timeout=5,
        )
        assert resp.status_code in (400, 403, 404)

    def test_avatar_path_traversal_double_encoded(self, base_url):
        resp = requests.get(
            f"{base_url}/storage/avatars/..%252F..%252Fetc%252Fpasswd",
            timeout=5,
        )
        assert resp.status_code in (400, 403, 404)

    def test_avatar_null_byte(self, base_url):
        resp = requests.get(
            f"{base_url}/storage/avatars/evil%00.png",
            timeout=5,
        )
        assert resp.status_code in (400, 403, 404)


@pytest.mark.slow
class TestRateLimiting:
    """Rate limiter fires on rapid auth requests."""

    def test_rapid_login_triggers_429(self, base_url):
        """Send 15 rapid login attempts — expect at least one 429."""
        # Wait for any existing rate limit to recover
        time.sleep(3)

        statuses = []
        for i in range(15):
            resp = requests.post(
                f"{base_url}/api/v1/auth/login",
                json={"username_or_email": "nobody", "password": "nope"},
                timeout=5,
            )
            statuses.append(resp.status_code)

        assert 429 in statuses, f"Expected 429 in statuses but got: {set(statuses)}"

    def test_rate_limit_recovers(self, base_url):
        """After triggering rate limit, waiting allows requests through."""
        # Drain the bucket
        for _ in range(12):
            requests.post(
                f"{base_url}/api/v1/auth/login",
                json={"username_or_email": "nobody", "password": "nope"},
                timeout=5,
            )

        # Wait for refill (10 tokens at 1/sec)
        time.sleep(12)

        resp = requests.post(
            f"{base_url}/api/v1/auth/login",
            json={"username_or_email": "nobody", "password": "nope"},
            timeout=5,
        )
        # Should get 401 (bad credentials) not 429 (rate limited)
        assert resp.status_code == 401
