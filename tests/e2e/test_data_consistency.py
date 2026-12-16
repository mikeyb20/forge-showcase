"""
Data Consistency
================
Verifies that mutations are reflected across all read paths:
profile → /users/me, /users/:id, /public/users/:username, activity feeds.
Avatar → profile, public profile, downloadable path.
Password change → activity feed.
"""

import time


class TestProfileConsistency:
    """Profile updates must be visible on every read path."""

    def test_profile_update_reflected_everywhere(self, make_user):
        user = make_user(suffix="consist")
        user_id = user.user_id
        username = user.user["username"]

        # Update profile
        resp = user.update_me(
            display_name="Consistency Check",
            bio="Verifying data flows correctly",
        )
        assert resp.status_code == 200

        # Read path 1: /users/me
        resp = user.get_me()
        assert resp.status_code == 200
        assert resp.json()["display_name"] == "Consistency Check"
        assert resp.json()["bio"] == "Verifying data flows correctly"

        # Read path 2: /users/:id (public)
        resp = user.get_user(user_id)
        assert resp.status_code == 200
        assert resp.json()["display_name"] == "Consistency Check"
        assert resp.json()["bio"] == "Verifying data flows correctly"

        # Read path 3: /public/users/:username
        resp = user.get_public_user(username)
        assert resp.status_code == 200
        assert resp.json()["display_name"] == "Consistency Check"
        assert resp.json()["bio"] == "Verifying data flows correctly"

        # Read path 4: activity feed should record the update
        time.sleep(0.3)
        resp = user.get_my_activity()
        assert resp.status_code == 200
        activities = resp.json()["activities"]
        update_actions = [a for a in activities if a["action"] == "user.profile_update"]
        assert len(update_actions) >= 1

    def test_second_update_overwrites_first(self, make_user):
        user = make_user(suffix="overwrite")

        user.update_me(display_name="First Name")
        resp = user.get_me()
        assert resp.json()["display_name"] == "First Name"

        user.update_me(display_name="Second Name")
        resp = user.get_me()
        assert resp.json()["display_name"] == "Second Name"


class TestAvatarConsistency:
    """Avatar upload reflected in profile, public profile, and downloadable."""

    def test_avatar_visible_across_all_paths(self, make_user, make_png):
        user = make_user(suffix="avatarcon")
        user_id = user.user_id
        username = user.user["username"]

        png_bytes = make_png(width=4, height=4)
        resp = user.upload_avatar(png_bytes)
        assert resp.status_code == 200
        avatar_path = resp.json()["avatar_path"]

        # /users/me
        resp = user.get_me()
        assert resp.json()["avatar_path"] == avatar_path

        # /users/:id
        resp = user.get_user(user_id)
        assert resp.json()["avatar_path"] == avatar_path

        # /public/users/:username
        resp = user.get_public_user(username)
        assert resp.json()["avatar_path"] == avatar_path

        # Direct download
        resp = user.download_avatar(avatar_path)
        assert resp.status_code == 200
        assert len(resp.content) > 0

    def test_avatar_re_upload_replaces_path(self, make_user, make_png):
        user = make_user(suffix="avreplace")

        # First upload
        resp = user.upload_avatar(make_png(color=(255, 0, 0)))
        assert resp.status_code == 200
        first_path = resp.json()["avatar_path"]

        # Second upload
        resp = user.upload_avatar(make_png(color=(0, 255, 0)))
        assert resp.status_code == 200
        second_path = resp.json()["avatar_path"]

        # Profile should show latest
        resp = user.get_me()
        assert resp.json()["avatar_path"] == second_path


class TestPasswordChangeConsistency:
    """Password change should appear in activity feed."""

    def test_password_change_in_activity(self, make_user):
        user = make_user(suffix="pwactivity")

        resp = user.change_password(user._password, "New_Activity_Pass_123!")
        assert resp.status_code == 200

        time.sleep(0.3)

        resp = user.get_my_activity()
        assert resp.status_code == 200
        activities = resp.json()["activities"]
        pw_actions = [a for a in activities if a["action"] == "user.password_change"]
        assert len(pw_actions) >= 1


class TestActivityFeedPagination:
    """Activity feed pagination returns correct cursors and no duplicates."""

    def test_activity_pagination(self, make_user):
        user = make_user(suffix="actpage")

        # Generate several activities
        for i in range(5):
            user.update_me(display_name=f"Page Test {i}")
        time.sleep(0.3)

        # Fetch first page (small limit)
        resp = user.get_my_activity(limit=3)
        assert resp.status_code == 200
        data = resp.json()
        page1 = data["activities"]
        assert len(page1) <= 3

        if data.get("has_more"):
            cursor = data["next_cursor"]
            resp = user.get_my_activity(
                limit=3,
                cursor_created_at=cursor["created_at"],
                cursor_id=cursor["id"],
            )
            assert resp.status_code == 200
            page2 = resp.json()["activities"]

            # No overlap between pages
            ids1 = {a["id"] for a in page1}
            ids2 = {a["id"] for a in page2}
            assert ids1.isdisjoint(ids2), "Pages should not overlap"
