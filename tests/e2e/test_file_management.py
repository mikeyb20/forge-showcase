"""
File Management
===============
Full CRUD: upload → list → metadata → download → delete → verify gone.
Pagination: upload multiple files, paginate with small limit.
Ownership isolation: user A's files invisible to user B.
"""

import time


class TestFileCRUD:
    """Complete file lifecycle: create, read, download, delete."""

    def test_upload_list_download_delete(self, make_user):
        user = make_user(suffix="filecrud")
        content = b"Hello, Forge file system! This is test content."

        # Upload
        resp = user.upload_file(content, filename="e2e_test.txt", content_type="text/plain")
        assert resp.status_code == 201
        file_data = resp.json()
        file_id = file_data["id"]
        assert file_data["filename"] == "e2e_test.txt"
        assert file_data["size_bytes"] == len(content)
        assert file_data["owner_id"] == user.user_id

        # List — should include our file
        resp = user.list_files()
        assert resp.status_code == 200
        files = resp.json()["files"]
        found = [f for f in files if f["id"] == file_id]
        assert len(found) == 1
        assert found[0]["filename"] == "e2e_test.txt"

        # Get metadata
        resp = user.get_file(file_id)
        assert resp.status_code == 200
        meta = resp.json()
        assert meta["id"] == file_id
        assert meta["filename"] == "e2e_test.txt"

        # Download — content should match
        resp = user.download_file(file_id)
        assert resp.status_code == 200
        assert resp.content == content

        # Delete
        resp = user.delete_file(file_id)
        assert resp.status_code == 204

        # Verify gone
        resp = user.get_file(file_id)
        assert resp.status_code == 404

        resp = user.download_file(file_id)
        assert resp.status_code == 404

    def test_upload_records_activity(self, make_user):
        user = make_user(suffix="fileact")
        resp = user.upload_file(b"activity test", filename="activity.txt")
        assert resp.status_code == 201

        time.sleep(0.3)

        resp = user.get_my_activity()
        assert resp.status_code == 200
        actions = [a["action"] for a in resp.json()["activities"]]
        assert "file.upload" in actions

    def test_delete_records_activity(self, make_user):
        user = make_user(suffix="filedel")
        resp = user.upload_file(b"delete me", filename="deleteme.txt")
        assert resp.status_code == 201
        file_id = resp.json()["id"]

        resp = user.delete_file(file_id)
        assert resp.status_code == 204

        time.sleep(0.3)

        resp = user.get_my_activity()
        assert resp.status_code == 200
        actions = [a["action"] for a in resp.json()["activities"]]
        assert "file.delete" in actions


class TestFilePagination:
    """Upload multiple files and paginate through them."""

    def test_paginate_files(self, make_user):
        user = make_user(suffix="filepage")

        # Upload 5 files
        file_ids = []
        for i in range(5):
            resp = user.upload_file(
                f"file content {i}".encode(),
                filename=f"page_test_{i}.txt",
            )
            assert resp.status_code == 201
            file_ids.append(resp.json()["id"])

        # Paginate with limit=2
        all_fetched = []
        cursor_params = {}

        for page_num in range(5):  # safety limit
            resp = user.list_files(limit=2, **cursor_params)
            assert resp.status_code == 200
            data = resp.json()
            page_files = data["files"]
            all_fetched.extend(page_files)

            if not data.get("has_more"):
                break

            cursor = data["next_cursor"]
            cursor_params = {
                "cursor_created_at": cursor["created_at"],
                "cursor_id": cursor["id"],
            }

        # All 5 files should appear exactly once
        fetched_ids = [f["id"] for f in all_fetched]
        for fid in file_ids:
            assert fid in fetched_ids, f"File {fid} missing from paginated results"

        # No duplicates
        assert len(fetched_ids) == len(set(fetched_ids)), "Duplicate files in pagination"


class TestFileOwnershipIsolation:
    """User A's files should be invisible to user B."""

    def test_other_user_cannot_see_files(self, make_user):
        user_a = make_user(suffix="fileownA")
        user_b = make_user(suffix="fileownB")

        # User A uploads a file
        resp = user_a.upload_file(b"private content", filename="private.txt")
        assert resp.status_code == 201
        file_id = resp.json()["id"]

        # User B lists files — should NOT see user A's file
        resp = user_b.list_files()
        assert resp.status_code == 200
        b_files = resp.json()["files"]
        b_ids = [f["id"] for f in b_files]
        assert file_id not in b_ids

        # User B tries to get metadata — should get 404
        resp = user_b.get_file(file_id)
        assert resp.status_code == 404

        # User B tries to download — should get 404
        resp = user_b.download_file(file_id)
        assert resp.status_code == 404

        # User B tries to delete — should get 404
        resp = user_b.delete_file(file_id)
        assert resp.status_code == 404
