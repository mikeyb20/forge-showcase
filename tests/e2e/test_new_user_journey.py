"""
New User Journey — Golden Path
================================
signup → verify defaults → update profile → verify persistence →
upload avatar → download avatar → verify avatar in profile →
check public profile → check activity feed → check global feed
"""

import time


class TestNewUserJourney:
    """End-to-end test of a new user's first session."""

    def test_full_journey(self, make_user, make_png, base_url):
        user = make_user(suffix="journey")
        username = user.user["username"]
        user_id = user.user_id

        # ── 1. Verify signup defaults ────────────────────────────────
        assert user.user["role"] == "member"
        assert user.user["theme_pref"] == "system"
        assert user.user["display_name"] is None or user.user["display_name"] == ""
        assert user.user["bio"] is None or user.user["bio"] == ""
        assert user.user["avatar_path"] is None or user.user["avatar_path"] == ""

        # GET /users/me should match signup response
        resp = user.get_me()
        assert resp.status_code == 200
        me = resp.json()
        assert me["username"] == username
        assert me["id"] == user_id

        # ── 2. Update profile ────────────────────────────────────────
        resp = user.update_me(
            display_name="Journey User",
            bio="Testing the golden path",
            theme_pref="dark",
        )
        assert resp.status_code == 200
        updated = resp.json()
        assert updated["display_name"] == "Journey User"
        assert updated["bio"] == "Testing the golden path"
        assert updated["theme_pref"] == "dark"

        # ── 3. Verify update persists ────────────────────────────────
        resp = user.get_me()
        assert resp.status_code == 200
        me = resp.json()
        assert me["display_name"] == "Journey User"
        assert me["bio"] == "Testing the golden path"
        assert me["theme_pref"] == "dark"

        # ── 4. Upload avatar ─────────────────────────────────────────
        png_bytes = make_png(width=8, height=8, color=(0, 128, 255))
        resp = user.upload_avatar(png_bytes)
        assert resp.status_code == 200
        avatar_path = resp.json()["avatar_path"]
        assert avatar_path.startswith("/storage/avatars/")

        # ── 5. Download avatar ───────────────────────────────────────
        resp = user.download_avatar(avatar_path)
        assert resp.status_code == 200
        assert len(resp.content) > 0
        # Should start with PNG signature
        assert resp.content[:4] == b"\x89PNG" or resp.content[:2] == b"\xff\xd8"  # PNG or JPEG

        # ── 6. Avatar reflected in profile ───────────────────────────
        resp = user.get_me()
        assert resp.status_code == 200
        assert resp.json()["avatar_path"] == avatar_path

        # ── 7. Public profile shows correct data ─────────────────────
        resp = user.get_public_user(username)
        assert resp.status_code == 200
        pub = resp.json()
        assert pub["username"] == username
        assert pub["display_name"] == "Journey User"
        assert pub["bio"] == "Testing the golden path"
        assert pub["avatar_path"] == avatar_path

        # GET /users/:id also works
        resp = user.get_user(user_id)
        assert resp.status_code == 200
        assert resp.json()["username"] == username

        # ── 8. Activity feed records actions ─────────────────────────
        # Small sleep to let async activity logging complete
        time.sleep(0.3)

        resp = user.get_my_activity()
        assert resp.status_code == 200
        activities = resp.json()["activities"]
        action_types = [a["action"] for a in activities]

        # Should have at minimum signup and profile update
        assert "user.signup" in action_types
        assert "user.profile_update" in action_types
        assert "user.avatar_upload" in action_types

        # ── 9. Global feed includes this user's activity ─────────────
        resp = user.get_global_activity()
        assert resp.status_code == 200
        global_activities = resp.json()["activities"]
        my_actions = [a for a in global_activities if a["user_id"] == user_id]
        assert len(my_actions) > 0

        # Global feed entries include embedded user info
        for act in my_actions:
            assert "user" in act
            assert act["user"]["username"] == username
