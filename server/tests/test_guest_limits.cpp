// Lane L4 (public-Forge hardening): what non-admin accounts can reach.
// Upload quota, guest-shareable media, share-link limits, playlist file checks.

#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <set>
#include <string>

#include "db/Database.h"
#include "services/FileService.h"
#include "services/MediaService.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

const std::string kStorage = "/tmp/forge_test_guest_limits";

struct Fixture {
    Database db{makeTestDbConfig(2)};
    FileService files{db, kStorage};
    MediaService media{db, files, kStorage};
    int admin = 0, alice = 0, bob = 0;

    Fixture() {
        ensureCryptoInit();
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        std::filesystem::create_directories(kStorage);
        admin = addUser("_gl4_admin", "admin");
        alice = addUser("_gl4_alice", "member");
        bob = addUser("_gl4_bob", "member");
    }
    ~Fixture() {
        cleanup();
        std::error_code ec;
        std::filesystem::remove_all(kStorage, ec);
    }
    int addUser(const std::string& name, const std::string& role) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', $3) RETURNING id",
                           {name, name + "@test.local", role})
            ->getInt("id");
    }
    void cleanup() {
        const std::string who = "(SELECT id FROM users WHERE username LIKE '\\_gl4\\_%')";
        db.executeRaw("DELETE FROM share_links WHERE created_by IN " + who);
        db.executeRaw("DELETE FROM playlists WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM chunked_uploads WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM folder_permissions WHERE user_id IN " + who);
        db.executeRaw("DELETE FROM activity_log WHERE user_id IN " + who);
        db.executeRaw("DELETE FROM files WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM folders WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM users WHERE username LIKE '\\_gl4\\_%'");
    }
    int save(int user, const std::string& name, const std::string& mime,
             const std::string& content, int folder = 0) {
        auto r = files.saveFile(user, name, content, mime, folder);
        REQUIRE(r.isOk());
        return r.value()["id"].get<int>();
    }
    int folder(int user, const std::string& name) {
        auto r = files.createFolder(user, name);
        REQUIRE(r.isOk());
        return r.value()["id"].get<int>();
    }
    void setQuota(int user, int64_t bytes) {
        db.execute("UPDATE users SET storage_quota_bytes = $1 WHERE id = $2",
                   {std::to_string(bytes), std::to_string(user)});
    }
    std::string quotaOf(int user) {
        return db.queryOne("SELECT storage_quota_bytes FROM users WHERE id = $1",
                           {std::to_string(user)})->get("storage_quota_bytes");
    }
};

} // namespace

TEST_CASE("L4: new accounts get the 2 GiB quota; admins never count below 50 GiB",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    CHECK(f.quotaOf(f.alice) == "2147483648");
    // An admin row with a small quota still gets the floor.
    f.setQuota(f.admin, 10);
    CHECK(f.files.saveFile(f.admin, "big.bin", std::string(1000, 'a'), "text/plain").isOk());
    f.setQuota(f.alice, 10);
    CHECK(f.files.saveFile(f.alice, "a.bin", std::string(11, 'a'), "text/plain").isErr());
    CHECK(f.files.saveFile(f.alice, "b.bin", std::string(10, 'b'), "text/plain").isOk());
}

TEST_CASE("L4: unfinished chunked uploads count against the quota",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    f.setQuota(f.alice, 1000);

    auto first = f.files.initChunkedUpload(f.alice, "a.bin", "application/octet-stream", 600);
    REQUIRE(first.isOk());
    const std::string id = first.value()["upload_id"].get<std::string>();
    // A second upload opened beside it would pass alone; together they are over.
    auto second = f.files.initChunkedUpload(f.alice, "b.bin", "application/octet-stream", 600);
    REQUIRE(second.isErr());
    CHECK(second.error().message == "Storage quota exceeded");
    // A simple upload counts the open one too.
    auto simple = f.files.saveFile(f.alice, "c.bin", std::string(500, 'c'), "application/octet-stream");
    REQUIRE(simple.isErr());
    CHECK(simple.error().message == "Storage quota exceeded");

    // Finishing counts the upload once (not as both open and new).
    REQUIRE(f.files.receiveChunk(f.alice, id, 0, std::string(600, 'a')).isOk());
    REQUIRE(f.files.completeChunkedUpload(f.alice, id).isOk());
    CHECK(f.files.saveFile(f.alice, "d.bin", std::string(401, 'd'), "text/plain").isErr());
    CHECK(f.files.saveFile(f.alice, "e.bin", std::string(400, 'e'), "text/plain").isOk());
}

TEST_CASE("L4: finishing a chunked upload re-checks the quota",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    f.setQuota(f.alice, 1000);
    auto up = f.files.initChunkedUpload(f.alice, "a.bin", "application/octet-stream", 600);
    REQUIRE(up.isOk());
    const std::string id = up.value()["upload_id"].get<std::string>();
    REQUIRE(f.files.receiveChunk(f.alice, id, 0, std::string(600, 'a')).isOk());
    f.setQuota(f.alice, 500);  // e.g. an admin lowered it meanwhile
    auto done = f.files.completeChunkedUpload(f.alice, id);
    REQUIRE(done.isErr());
    CHECK(done.error().message == "Storage quota exceeded");
    // The upload stays open, so it can finish once there is room.
    auto status = f.files.getUploadStatus(f.alice, id);
    REQUIRE(status.isOk());
    CHECK(status.value()["status"] == "active");
}

TEST_CASE("L4: a user can't hold more than 16 unfinished uploads",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    for (int i = 0; i < FileService::kMaxOpenUploadsPerUser; ++i) {
        REQUIRE(f.files.initChunkedUpload(f.alice, "x.bin", "application/octet-stream", 10).isOk());
    }
    auto over = f.files.initChunkedUpload(f.alice, "x.bin", "application/octet-stream", 10);
    REQUIRE(over.isErr());
    CHECK(over.error().code == ErrorCode::BadRequest);
}

TEST_CASE("L4: media is audio or video by MIME type or extension", "[guest_limits][l4]") {
    CHECK(FileService::isMediaFile("audio/mpeg", "x"));
    CHECK(FileService::isMediaFile("VIDEO/mp4", "x"));
    CHECK(FileService::isMediaFile("application/octet-stream", "Song.FLAC"));
    CHECK(FileService::isMediaFile("", "film.mkv"));
    CHECK_FALSE(FileService::isMediaFile("image/png", "cover.png"));
    CHECK_FALSE(FileService::isMediaFile("application/pdf", "notes.pdf"));
    CHECK_FALSE(FileService::isMediaFile("text/plain", "mp3"));
}

TEST_CASE("L4: someone else's audio is reachable only once an admin marks it shareable",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int music = f.folder(f.admin, "Music");
    const int song = f.save(f.admin, "song.mp3", "audio/mpeg", "ID3 fake song", music);
    const int film = f.save(f.admin, "film.bin", "application/octet-stream", "film", music);
    f.db.execute("UPDATE files SET filename = 'film.mkv' WHERE id = $1", {std::to_string(film)});
    const int doc = f.save(f.admin, "readme.txt", "text/plain", "hello", music);
    REQUIRE(f.files.shareFolder(f.admin, music, f.alice, "view").isOk());

    // Shared folder: the member sees the text file, not the media.
    auto listed = f.files.getFolder(f.alice, music);
    REQUIRE(listed.isOk());
    std::set<int> ids;
    for (const auto& file : listed.value()["files"]) ids.insert(file["id"].get<int>());
    CHECK(ids == std::set<int>{doc});
    CHECK(f.files.getFileMeta(doc, f.alice).isOk());
    CHECK(f.files.getFileMeta(song, f.alice).isErr());
    CHECK(f.files.getFileMetaForRange(song, f.alice).isErr());
    CHECK(f.files.getFileMeta(film, f.alice).isErr());
    // The owner and admins are not limited.
    CHECK(f.files.getFileMeta(song, f.admin).isOk());

    // Only admins mark files.
    auto refused = f.files.setGuestShareable("member", song, true);
    REQUIRE(refused.isErr());
    CHECK(refused.error().code == ErrorCode::Forbidden);
    auto marked = f.files.setGuestShareable("admin", song, true);
    REQUIRE(marked.isOk());
    CHECK(marked.value()["guest_shareable"] == true);
    CHECK(f.files.getFileMeta(song, f.alice).isOk());
    CHECK(f.files.getFileMeta(film, f.alice).isErr());

    // A whole folder (and sub-folders) at once: only its audio/video changes.
    auto all = f.files.setFolderGuestShareable("admin", music, true);
    REQUIRE(all.isOk());
    CHECK(all.value()["updated"] == 2);
    CHECK(f.files.getFileMeta(film, f.alice).isOk());
    REQUIRE(f.files.setFolderGuestShareable("admin", music, false).isOk());
    CHECK(f.files.getFileMeta(song, f.alice).isErr());
    CHECK(f.files.setFolderGuestShareable("admin", 999999999, true).error().code ==
          ErrorCode::NotFound);
}

TEST_CASE("L4: playlists only take files the caller may play, and hide the rest",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int adminSong = f.save(f.admin, "mine.mp3", "audio/mpeg", "admin song");
    const int aliceSong = f.save(f.alice, "alice.mp3", "audio/mpeg", "alice song");

    auto list = f.media.createPlaylist(f.alice, "Mix", true);
    REQUIRE(list.isOk());
    const int pl = list.value()["id"].get<int>();
    // Any file id used to be accepted, showing other users' file names and tags.
    auto sneaky = f.media.addTrack(pl, f.alice, adminSong, std::nullopt);
    REQUIRE(sneaky.isErr());
    CHECK(sneaky.error().code == ErrorCode::NotFound);
    REQUIRE(f.media.addTrack(pl, f.alice, aliceSong, std::nullopt).isOk());

    // Bob opens Alice's shared playlist: Alice's own song is not marked, so he sees nothing.
    auto bobView = f.media.getPlaylistWithTracks(pl, f.bob);
    REQUIRE(bobView.isOk());
    CHECK(bobView.value()["tracks"].empty());
    // Alice sees her own; an admin sees everything.
    CHECK(f.media.getPlaylistWithTracks(pl, f.alice).value()["tracks"].size() == 1);
    CHECK(f.media.getPlaylistWithTracks(pl, f.admin).value()["tracks"].size() == 1);
    REQUIRE(f.files.setGuestShareable("admin", aliceSong, true).isOk());
    CHECK(f.media.getPlaylistWithTracks(pl, f.bob).value()["tracks"].size() == 1);
}

TEST_CASE("L4: share links have per-role limits and can be revoked",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int doc = f.save(f.alice, "doc.txt", "text/plain", "hello");
    const int song = f.save(f.alice, "song.mp3", "audio/mpeg", "a song");
    const int adminDoc = f.save(f.admin, "admin.txt", "text/plain", "admin");

    // Members: 3 days at most; admins: 30 days.
    CHECK(f.files.createShareLink(f.alice, "member", doc, FileService::kMemberShareMaxHours + 1)
              .error().code == ErrorCode::BadRequest);
    CHECK(f.files.createShareLink(f.alice, "member", doc, 0).isErr());
    CHECK(f.files.createShareLink(f.admin, "admin", adminDoc, FileService::kAdminShareMaxHours).isOk());
    CHECK(f.files.createShareLink(f.admin, "admin", adminDoc, FileService::kAdminShareMaxHours + 1)
              .isErr());

    // Audio/video needs the admin's mark, for the link and for every download after.
    auto noSong = f.files.createShareLink(f.alice, "member", song, 24);
    REQUIRE(noSong.isErr());
    CHECK(noSong.error().code == ErrorCode::BadRequest);
    REQUIRE(f.files.setGuestShareable("admin", song, true).isOk());
    auto songLink = f.files.createShareLink(f.alice, "member", song, 24);
    REQUIRE(songLink.isOk());
    const std::string songToken = songLink.value()["token"].get<std::string>();
    CHECK(f.files.getFileByShareToken(songToken).isOk());
    REQUIRE(f.files.setGuestShareable("admin", song, false).isOk());
    CHECK(f.files.getFileByShareToken(songToken).isErr());

    // Revoke: owner or admin, nobody else.
    auto link = f.files.createShareLink(f.alice, "member", doc, 24);
    REQUIRE(link.isOk());
    const std::string token = link.value()["token"].get<std::string>();
    CHECK(f.files.getFileByShareToken(token).isOk());
    CHECK(f.files.revokeShareLinks(f.bob, "member", doc).error().code == ErrorCode::NotFound);
    auto revoked = f.files.revokeShareLinks(f.alice, "member", doc);
    REQUIRE(revoked.isOk());
    CHECK(revoked.value()["revoked"] == 1);
    CHECK(f.files.getFileByShareToken(token).isErr());

    // At most 10 live links for a member (the song's link is still live: end it first).
    REQUIRE(f.files.revokeShareLinks(f.alice, "member", song).isOk());
    for (int i = 0; i < FileService::kMemberMaxLiveShareLinks; ++i) {
        REQUIRE(f.files.createShareLink(f.alice, "member", doc, 1).isOk());
    }
    auto over = f.files.createShareLink(f.alice, "member", doc, 1);
    REQUIRE(over.isErr());
    CHECK(over.error().code == ErrorCode::BadRequest);
    REQUIRE(f.files.revokeShareLinks(f.admin, "admin", doc).isOk());
    CHECK(f.files.createShareLink(f.alice, "member", doc, 1).isOk());
}

TEST_CASE("L4 A-9: a folder sharee with Edit can rename but not move the folder",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int shared = f.folder(f.alice, "shared");
    const int aliceOther = f.folder(f.alice, "other");
    const int bobOwn = f.folder(f.bob, "mine");
    REQUIRE(f.files.shareFolder(f.alice, shared, f.bob, "edit").isOk());

    // Rename (no move) is still an Edit action.
    CHECK(f.files.updateFolder(f.bob, shared, "renamed", -1).isOk());
    // Moving it under his own folder would have made him its admin.
    auto steal = f.files.updateFolder(f.bob, shared, "", bobOwn);
    REQUIRE(steal.isErr());
    CHECK(steal.error().code == ErrorCode::Forbidden);
    CHECK(f.files.checkFolderPermission(f.bob, shared) == PermissionLevel::Edit);
    CHECK(f.files.updateFolder(f.bob, shared, "", 0).isErr());

    // The owner moves freely within their own folders, never into someone else's.
    CHECK(f.files.updateFolder(f.alice, shared, "", aliceOther).isOk());
    REQUIRE(f.files.shareFolder(f.bob, bobOwn, f.alice, "edit").isOk());
    auto cross = f.files.updateFolder(f.alice, shared, "", bobOwn);
    REQUIRE(cross.isErr());
    CHECK(cross.error().code == ErrorCode::BadRequest);
}

TEST_CASE("L4 A-13: an expired upload takes no chunks, can't finish, and is cleaned up",
          "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    auto up = f.files.initChunkedUpload(f.alice, "a.bin", "application/octet-stream", 20);
    REQUIRE(up.isOk());
    const std::string id = up.value()["upload_id"].get<std::string>();
    REQUIRE(f.files.receiveChunk(f.alice, id, 0, std::string(20, 'a')).isOk());
    const auto chunkDir = std::filesystem::path(kStorage) / "chunks" / id;
    CHECK(std::filesystem::exists(chunkDir));

    f.db.execute("UPDATE chunked_uploads SET expires_at = NOW() - interval '1 minute' "
                 "WHERE id = $1", {id});
    auto late = f.files.receiveChunk(f.alice, id, 0, std::string(20, 'a'));
    REQUIRE(late.isErr());
    CHECK(late.error().message == "Upload has expired; start it again");
    auto done = f.files.completeChunkedUpload(f.alice, id);
    REQUIRE(done.isErr());

    CHECK(f.files.pruneExpiredUploads() >= 1);
    CHECK_FALSE(std::filesystem::exists(chunkDir));
    auto status = f.files.getUploadStatus(f.alice, id);
    REQUIRE(status.isOk());
    CHECK(status.value()["status"] == "expired");
    // An expired upload no longer counts toward the 16 open ones or the quota.
    f.setQuota(f.alice, 30);
    CHECK(f.files.initChunkedUpload(f.alice, "b.bin", "application/octet-stream", 25).isOk());
}

TEST_CASE("L4 A-19: share-link tokens are stored hashed", "[guest_limits][l4][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int doc = f.save(f.alice, "doc.txt", "text/plain", "hello");
    auto link = f.files.createShareLink(f.alice, "member", doc, 24);
    REQUIRE(link.isOk());
    const std::string token = link.value()["token"].get<std::string>();
    auto row = f.db.queryOne("SELECT token FROM share_links WHERE file_id = $1",
                             {std::to_string(doc)});
    REQUIRE(row);
    CHECK(row->get("token") != token);
    CHECK(row->get("token") == Crypto::sha256Hex(token));
    CHECK(f.files.getFileByShareToken(token).isOk());
    // The stored hash is not itself a working token.
    CHECK(f.files.getFileByShareToken(row->get("token")).isErr());
}

TEST_CASE("Files: a folder tells the viewer their own permission (T9)",
          "[guest_limits][file_service][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int shared = f.folder(f.alice, "t9-shared");
    REQUIRE(f.files.shareFolder(f.alice, shared, f.bob, "view").isOk());

    auto mine = f.files.getFolder(f.alice, shared);
    REQUIRE(mine.isOk());
    CHECK(mine.value()["my_permission"] == "admin");
    auto theirs = f.files.getFolder(f.bob, shared);
    REQUIRE(theirs.isOk());
    CHECK(theirs.value()["my_permission"] == "view");

    REQUIRE(f.files.updateFolderPermission(f.alice, shared, f.bob, "edit").isOk());
    CHECK(f.files.getFolder(f.bob, shared).value()["my_permission"] == "edit");
}

TEST_CASE("Files: a name that is not valid UTF-8 is refused, not mangled (E10)",
          "[guest_limits][file_service][names][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    auto bad = f.files.saveFile(f.alice, "caf\xE9.txt", "x", "text/plain");
    REQUIRE(bad.isErr());
    CHECK(bad.error().message == FileService::kBadNameUtf8);
    CHECK(f.files.createFolder(f.alice, "caf\xE9").isErr());
    CHECK(f.files.initChunkedUpload(f.alice, "caf\xE9.bin", "application/octet-stream", 10)
              .isErr());

    // A valid UTF-8 name is kept as given, and its disk file stays in the user's directory
    // under a name short enough for the filesystem.
    std::string longName;
    for (int i = 0; i < 120; ++i) longName += "\xC3\xA9";
    longName += ".txt";
    auto ok = f.files.saveFile(f.alice, longName, "hello", "text/plain");
    REQUIRE(ok.isOk());
    const int id = ok.value()["id"].get<int>();
    const std::string name = ok.value()["filename"].get<std::string>();
    CHECK(name.size() <= FileService::kMaxFilenameBytes);
    CHECK(name.substr(name.size() - 4) == ".txt");
    auto row = f.db.queryOne("SELECT filepath FROM files WHERE id = $1", {std::to_string(id)});
    REQUIRE(row);
    const std::filesystem::path disk = row->get("filepath");
    CHECK(disk.string().rfind(kStorage + "/files/" + std::to_string(f.alice) + "/", 0) == 0);
    CHECK(disk.filename().string().size() < 255);
    CHECK(std::filesystem::exists(disk));

    auto dots = f.files.saveFile(f.alice, "../../x.txt", "y", "text/plain");
    REQUIRE(dots.isOk());
    auto drow = f.db.queryOne("SELECT filepath FROM files WHERE id = $1",
                              {std::to_string(dots.value()["id"].get<int>())});
    REQUIRE(drow);
    CHECK(std::filesystem::path(drow->get("filepath")).parent_path() == disk.parent_path());
}
