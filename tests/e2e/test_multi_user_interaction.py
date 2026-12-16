"""
Multi-User Interaction
======================
Admin invite flow, role boundaries, invite lifecycle (create/use/reuse/delete).
"""

import time

from conftest import ForgeAPI


class TestInviteLifecycle:
    """Admin creates invites, users consume them, lifecycle rules enforced."""

    def test_admin_creates_invite_user_signs_up(self, admin_user, base_url):
        # Admin creates an invite
        resp = admin_user.admin_create_invite(expires_in_hours=1)
        assert resp.status_code == 201
        invite = resp.json()
        assert "code" in invite
        assert len(invite["code"]) == 32
        invite_code = invite["code"]
        invite_id = invite["id"]

        # New user signs up with the invite
        user = ForgeAPI(base_url)
        resp = user.signup(
            "_e2e_invited_user",
            "_e2e_invited_user@test.local",
            "Invited_Pass_123!",
            invite_code,
        )
        assert resp.status_code == 200
        assert user.user["role"] == "member"

        # Verify invite is now marked as used in the invite list
        resp = admin_user.admin_list_invites()
        assert resp.status_code == 200
        invites = resp.json()["items"]
        used_invite = next((i for i in invites if i["id"] == invite_id), None)
        assert used_invite is not None
        assert used_invite["used_by"] is not None

    def test_invite_reuse_rejected(self, admin_user, base_url):
        # Create and consume an invite
        resp = admin_user.admin_create_invite(expires_in_hours=1)
        assert resp.status_code == 201
        code = resp.json()["code"]

        user1 = ForgeAPI(base_url)
        resp = user1.signup(
            "_e2e_reuse_first",
            "_e2e_reuse_first@test.local",
            "Reuse_Pass_123!",
            code,
        )
        assert resp.status_code == 200

        # Second signup with same code should fail
        user2 = ForgeAPI(base_url)
        resp = user2.signup(
            "_e2e_reuse_second",
            "_e2e_reuse_second@test.local",
            "Reuse_Pass_123!",
            code,
        )
        assert resp.status_code == 400

    def test_admin_deletes_unused_invite(self, admin_user):
        resp = admin_user.admin_create_invite(expires_in_hours=1)
        assert resp.status_code == 201
        invite_id = resp.json()["id"]

        # Delete unused invite — should succeed
        resp = admin_user.admin_delete_invite(invite_id)
        assert resp.status_code == 204

    def test_admin_cannot_delete_used_invite(self, admin_user, base_url):
        # Create and consume an invite
        resp = admin_user.admin_create_invite(expires_in_hours=1)
        assert resp.status_code == 201
        code = resp.json()["code"]
        invite_id = resp.json()["id"]

        user = ForgeAPI(base_url)
        resp = user.signup(
            "_e2e_del_used",
            "_e2e_del_used@test.local",
            "Used_Pass_123!",
            code,
        )
        assert resp.status_code == 200

        # Delete used invite — should fail with 400
        resp = admin_user.admin_delete_invite(invite_id)
        assert resp.status_code == 400


class TestRoleBoundaries:
    """Regular users cannot access admin endpoints."""

    def test_regular_user_cannot_list_admin_users(self, make_user):
        user = make_user(suffix="nonadmin")
        resp = user.admin_list_users()
        assert resp.status_code == 403

    def test_regular_user_cannot_create_invite(self, make_user):
        user = make_user(suffix="noinvite")
        resp = user.admin_create_invite()
        assert resp.status_code == 403

    def test_regular_user_cannot_list_invites(self, make_user):
        user = make_user(suffix="nolist")
        resp = user.admin_list_invites()
        assert resp.status_code == 403

    def test_admin_sees_all_users(self, admin_user, make_user):
        user = make_user(suffix="visible")
        username = user.user["username"]

        resp = admin_user.admin_list_users(search=username)
        assert resp.status_code == 200
        items = resp.json()["items"]
        found = [u for u in items if u["username"] == username]
        assert len(found) == 1
