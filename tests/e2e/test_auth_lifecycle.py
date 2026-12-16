"""
Auth Lifecycle
==============
Full cycle: signup → use token → logout → re-login → refresh → verify.
Password change: old password fails, new works.
Email login: signup with username, login with email.
"""

import time


class TestAuthLifecycle:
    """Complete authentication flow including token refresh and password change."""

    def test_signup_use_logout_relogin_refresh(self, make_user):
        user = make_user(suffix="authlife")
        username = user.user["username"]
        password = user._password

        # Token works
        resp = user.get_me()
        assert resp.status_code == 200
        assert resp.json()["username"] == username

        # Logout
        resp = user.logout()
        assert resp.status_code == 200
        assert user.token is None

        # Token is gone — /users/me should fail
        resp = user.get_me()
        assert resp.status_code == 401

        # Re-login
        resp = user.login(username, password)
        assert resp.status_code == 200
        assert user.token is not None

        # Wait so the refresh token gets a different `iat` timestamp
        time.sleep(1.1)

        # Refresh — get a new access token
        first_token = user.token
        resp = user.refresh()
        assert resp.status_code == 200
        assert user.token is not None
        assert user.token != first_token  # should be a new JWT (different iat)

        # New token works
        resp = user.get_me()
        assert resp.status_code == 200
        assert resp.json()["username"] == username

    def test_password_change(self, make_user):
        user = make_user(suffix="pwchange")
        username = user.user["username"]
        old_password = user._password
        new_password = "New_Secure_Pass_456!"

        # Change password
        resp = user.change_password(old_password, new_password)
        assert resp.status_code == 200

        # Logout
        user.logout()

        # Old password should fail
        resp = user.login(username, old_password)
        assert resp.status_code == 401

        # New password should work
        resp = user.login(username, new_password)
        assert resp.status_code == 200
        assert user.token is not None

    def test_email_login(self, make_user):
        user = make_user(suffix="emaillogin")
        email = user.user["email"]
        password = user._password

        # Logout first
        user.logout()

        # Login using email instead of username
        resp = user.login(email, password)
        assert resp.status_code == 200
        assert user.user["email"] == email

    def test_wrong_password_rejected(self, make_user):
        user = make_user(suffix="wrongpw")
        username = user.user["username"]

        user.logout()

        resp = user.login(username, "completely_wrong_password")
        assert resp.status_code == 401

    def test_refresh_after_logout_fails(self, make_user, base_url):
        """After logout, refresh token cookie should be invalidated."""
        from conftest import ForgeAPI

        user = make_user(suffix="reflogout")

        # Logout invalidates the refresh token
        user.logout()

        # Attempting to refresh should fail
        resp = user.refresh()
        assert resp.status_code == 401
