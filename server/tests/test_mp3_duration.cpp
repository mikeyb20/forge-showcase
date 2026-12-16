#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "db/Database.h"
#include "services/FileService.h"
#include "services/MediaService.h"
#include "util/Logger.h"
#include "util/Mp3Duration.h"
#include "test_helpers.h"

using namespace forge::test;
using Catch::Approx;

namespace {

void putBE32(std::vector<uint8_t>& v, size_t at, uint32_t x) {
    v[at] = static_cast<uint8_t>(x >> 24);
    v[at + 1] = static_cast<uint8_t>(x >> 16);
    v[at + 2] = static_cast<uint8_t>(x >> 8);
    v[at + 3] = static_cast<uint8_t>(x);
}

// MPEG2 Layer III, 22050 Hz, mono, no CRC. bitrateIdx 7 = 56 kbps, 4 = 32 kbps.
void putMpeg2MonoHeader(std::vector<uint8_t>& v, size_t at, int bitrateIdx) {
    v[at] = 0xFF;
    v[at + 1] = 0xF3;
    v[at + 2] = static_cast<uint8_t>(bitrateIdx << 4);
    v[at + 3] = 0xC0;
}

// MPEG1 Layer III, 44100 Hz, stereo, no CRC. bitrateIdx 9 = 128 kbps, 5 = 64 kbps.
void putMpeg1StereoHeader(std::vector<uint8_t>& v, size_t at, int bitrateIdx) {
    v[at] = 0xFF;
    v[at + 1] = 0xFB;
    v[at + 2] = static_cast<uint8_t>(bitrateIdx << 4);
    v[at + 3] = 0x00;
}

// What LAME/ffmpeg writes for a 60 s, 32 kbps, 22050 Hz mono file: an Info frame
// at 56 kbps (big enough for the tag) followed by 32 kbps audio frames.
std::vector<uint8_t> lowBitrateInfoStream(uint32_t frames, size_t totalBytes) {
    std::vector<uint8_t> v(totalBytes, 0x00);
    putMpeg2MonoHeader(v, 0, 7);              // 56 kbps → 182-byte frame
    std::memcpy(&v[4 + 9], "Info", 4);        // MPEG2 mono side info = 9 bytes
    putBE32(v, 4 + 9 + 4, 0x3);               // frames + bytes present
    putBE32(v, 4 + 9 + 8, frames);
    putBE32(v, 4 + 9 + 12, static_cast<uint32_t>(totalBytes));
    putMpeg2MonoHeader(v, 182, 4);            // first real audio frame, 32 kbps
    return v;
}

} // namespace

TEST_CASE("Mp3Duration: frame header decoding", "[media][unit]") {
    std::vector<uint8_t> v(4);
    putMpeg2MonoHeader(v, 0, 7);
    auto h = forge::mp3::parseFrameHeader(v.data());
    REQUIRE(h);
    CHECK(h->version == 2);
    CHECK(h->layer == 3);
    CHECK(h->bitrateKbps == 56);
    CHECK(h->sampleRate == 22050);
    CHECK(h->samplesPerFrame == 576);
    CHECK(h->frameBytes == 182);
    CHECK(h->mono);

    putMpeg1StereoHeader(v, 0, 9);
    h = forge::mp3::parseFrameHeader(v.data());
    REQUIRE(h);
    CHECK(h->version == 1);
    CHECK(h->bitrateKbps == 128);
    CHECK(h->samplesPerFrame == 1152);
    CHECK(h->frameBytes == 417);

    // Reserved version / layer, free-format and bad bitrate, bad sample rate.
    const uint8_t bad[][4] = {
        {0xFF, 0xEB, 0x90, 0x00},  // version 01 reserved
        {0xFF, 0xF9, 0x90, 0x00},  // layer 00 reserved
        {0xFF, 0xFB, 0x00, 0x00},  // free-format bitrate
        {0xFF, 0xFB, 0xF0, 0x00},  // bitrate index 15
        {0xFF, 0xFB, 0x9C, 0x00},  // sample-rate index 3
        {0xFE, 0xFB, 0x90, 0x00},  // no sync
    };
    for (const auto& b : bad) CHECK_FALSE(forge::mp3::parseFrameHeader(b));
}

TEST_CASE("Mp3Duration: Info frame count beats first-frame bitrate", "[media][unit]") {
    // 60 s at 22050 Hz / 576 samples per frame = 2296.875 → 2297 frames.
    const uint32_t frames = 2297;
    const size_t bytes = 240000;  // ~32 kbps over 60 s
    auto v = lowBitrateInfoStream(frames, bytes);

    auto est = forge::mp3::estimateDuration(v.data(), v.size(), static_cast<int64_t>(bytes));
    REQUIRE(est);
    CHECK(est->durationSeconds == Approx(60.0).margin(0.05));
    CHECK(est->bitrateKbps == 32);
    // The old estimator took 56 kbps from the Info frame: 240000*8/56000 = 34.3 s (57%).
}

TEST_CASE("Mp3Duration: Xing VBR header (MPEG1 stereo)", "[media][unit]") {
    std::vector<uint8_t> v(8192, 0x00);
    putMpeg1StereoHeader(v, 0, 5);            // 64 kbps → 208-byte frame
    std::memcpy(&v[4 + 32], "Xing", 4);       // MPEG1 stereo side info = 32 bytes
    putBE32(v, 4 + 32 + 4, 0x1);              // frames only
    putBE32(v, 4 + 32 + 8, 2297);             // 2297 * 1152 / 44100 = 60.0 s
    putMpeg1StereoHeader(v, 208, 9);

    const int64_t audioBytes = 1'200'000;     // 160 kbps average
    auto est = forge::mp3::estimateDuration(v.data(), v.size(), audioBytes);
    REQUIRE(est);
    CHECK(est->durationSeconds == Approx(60.0).margin(0.05));
    CHECK(est->bitrateKbps == 160);
}

TEST_CASE("Mp3Duration: VBRI header", "[media][unit]") {
    std::vector<uint8_t> v(8192, 0x00);
    putMpeg1StereoHeader(v, 0, 9);
    std::memcpy(&v[36], "VBRI", 4);
    putBE32(v, 36 + 10, 960000);              // bytes
    putBE32(v, 36 + 14, 1148);                // frames: 1148 * 1152 / 44100 = 29.99 s
    putMpeg1StereoHeader(v, 417, 9);

    auto est = forge::mp3::estimateDuration(v.data(), v.size(), 960000);
    REQUIRE(est);
    CHECK(est->durationSeconds == Approx(1148.0 * 1152 / 44100).margin(0.01));
}

TEST_CASE("Mp3Duration: CBR without a VBR header", "[media][unit]") {
    std::vector<uint8_t> v(4096, 0x00);
    putMpeg1StereoHeader(v, 0, 9);
    putMpeg1StereoHeader(v, 417, 9);

    const int64_t audioBytes = 160000;        // 10 s at 128 kbps
    auto est = forge::mp3::estimateDuration(v.data(), v.size(), audioBytes);
    REQUIRE(est);
    CHECK(est->durationSeconds == Approx(10.0).margin(0.001));
    CHECK(est->bitrateKbps == 128);
}

TEST_CASE("Mp3Duration: skips a false sync in leading junk", "[media][unit]") {
    std::vector<uint8_t> v(4096, 0x00);
    // Junk that looks like a 56 kbps MPEG2 header but has no frame after it.
    putMpeg2MonoHeader(v, 10, 7);
    const size_t start = 600;
    putMpeg1StereoHeader(v, start, 9);
    putMpeg1StereoHeader(v, start + 417, 9);

    const int64_t audioBytes = 160000 + static_cast<int64_t>(start);
    auto est = forge::mp3::estimateDuration(v.data(), v.size(), audioBytes);
    REQUIRE(est);
    CHECK(est->bitrateKbps == 128);
    CHECK(est->durationSeconds == Approx(10.0).margin(0.001));
}

TEST_CASE("Mp3Duration: no frames → no estimate", "[media][unit]") {
    std::vector<uint8_t> v(4096, 0x00);
    CHECK_FALSE(forge::mp3::estimateDuration(v.data(), v.size(), 4096));
    CHECK_FALSE(forge::mp3::estimateDuration(v.data(), 2, 4096));
    CHECK_FALSE(forge::mp3::estimateDuration(nullptr, 0, 0));
}

TEST_CASE("Media: backfill recomputes durations from the old estimator", "[media][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    auto cfg = makeTestDbConfig();
    forge::Database db(cfg);
    // Older test DBs may predate migration 017; mirror it so the test is standalone.
    db.execute("ALTER TABLE media_metadata ADD COLUMN IF NOT EXISTS "
               "duration_rev SMALLINT NOT NULL DEFAULT 0");

    db.execute("DELETE FROM users WHERE username = '_mp3dur_user'");
    db.execute("INSERT INTO users (username, email, password_hash, role) "
               "VALUES ('_mp3dur_user', '_mp3dur_user@test.com', 'x', 'member')");
    auto u = db.queryOne("SELECT id FROM users WHERE username = '_mp3dur_user'");
    REQUIRE(u);
    const std::string userId = u->get("id");

    const std::string dir = "/tmp/forge_test_mp3dur";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string path = dir + "/low.mp3";
    {
        auto bytes = lowBitrateInfoStream(2297, 240000);
        std::ofstream f(path, std::ios::binary);
        f.write(reinterpret_cast<const char*>(bytes.data()),
                static_cast<std::streamsize>(bytes.size()));
    }

    db.execute("INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
               "VALUES ($1, 'low.mp3', $2, 'audio/mpeg', 240000)",
               {userId, path});
    auto f = db.queryOne("SELECT id FROM files WHERE owner_id = $1", {userId});
    REQUIRE(f);
    const std::string fileId = f->get("id");
    // A row as the old estimator stored it: 57% of the real length.
    db.execute("INSERT INTO media_metadata (file_id, duration_seconds, codec, bitrate, duration_rev) "
               "VALUES ($1, 34.28, 'audio/mpeg', 56, 0)",
               {fileId});

    forge::FileService fs(db, dir);
    forge::MediaService ms(db, fs, dir);
    CHECK(ms.backfillMp3Durations() >= 1);

    auto row = db.queryOne(
        "SELECT duration_seconds, bitrate, duration_rev FROM media_metadata WHERE file_id = $1",
        {fileId});
    REQUIRE(row);
    CHECK(std::stod(row->get("duration_seconds")) == Approx(60.0).margin(0.05));
    CHECK(row->get("bitrate") == "32");
    CHECK(row->get("duration_rev") == std::to_string(forge::MediaService::kDurationRev));

    // Idempotent: nothing left to fix for this file.
    auto pending = db.queryOne(
        "SELECT COUNT(*) AS n FROM media_metadata WHERE file_id = $1 AND duration_rev < $2",
        {fileId, std::to_string(forge::MediaService::kDurationRev)});
    REQUIRE(pending);
    CHECK(pending->get("n") == "0");

    db.execute("DELETE FROM users WHERE username = '_mp3dur_user'");
    std::filesystem::remove_all(dir);
}

namespace {

// ID3v2.3 tag of `bodySize` bytes (all padding) in front of `audio`.
std::vector<uint8_t> withId3Padding(const std::vector<uint8_t>& audio, uint32_t bodySize) {
    std::vector<uint8_t> out = {'I', 'D', '3', 3, 0, 0,
                                static_cast<uint8_t>((bodySize >> 21) & 0x7F),
                                static_cast<uint8_t>((bodySize >> 14) & 0x7F),
                                static_cast<uint8_t>((bodySize >> 7) & 0x7F),
                                static_cast<uint8_t>(bodySize & 0x7F)};
    out.resize(out.size() + bodySize, 0);
    out.insert(out.end(), audio.begin(), audio.end());
    return out;
}

void writeBytes(const std::string& path, const std::vector<uint8_t>& bytes) {
    std::ofstream f(path, std::ios::binary);
    f.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
}

} // namespace

TEST_CASE("Media: backfill handles big ID3 tags, unreadable and missing files, in batches",
          "[media][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    auto cfg = makeTestDbConfig();
    forge::Database db(cfg);

    db.execute("DELETE FROM users WHERE username = '_mp3big_user'");
    db.execute("INSERT INTO users (username, email, password_hash, role) "
               "VALUES ('_mp3big_user', '_mp3big_user@test.com', 'x', 'member')");
    auto u = db.queryOne("SELECT id FROM users WHERE username = '_mp3big_user'");
    REQUIRE(u);
    const std::string userId = u->get("id");

    const std::string dir = "/tmp/forge_test_mp3big";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const uint32_t body = 1536 * 1024;  // a 1.5 MB embedded cover, past the 1 MB read cap
    writeBytes(dir + "/cover.mp3", withId3Padding(lowBitrateInfoStream(2297, 240000), body));
    writeBytes(dir + "/junk.mp3", std::vector<uint8_t>(4096, 0));

    auto addRow = [&](const std::string& name) {
        auto f = db.queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, $2, $3, 'audio/mpeg', 1) RETURNING id",
            {userId, name, dir + "/" + name});
        REQUIRE(f);
        db.execute("INSERT INTO media_metadata (file_id, duration_seconds, codec, bitrate, duration_rev) "
                   "VALUES ($1, 12.5, 'audio/mpeg', 0, 0)",
                   {f->get("id")});
        return f->get("id");
    };
    const std::string cover = addRow("cover.mp3");
    const std::string junk = addRow("junk.mp3");
    const std::string gone = addRow("gone.mp3");  // never written: an unmounted drive

    forge::FileService fs(db, dir);
    forge::MediaService ms(db, fs, dir);

    auto meta = ms.extractId3(dir + "/cover.mp3");
    CHECK(meta.id3TagSize == static_cast<size_t>(body) + 10);

    // One row per batch, resuming after the last file id.
    auto first = ms.backfillMp3DurationBatch(std::stoi(cover) - 1, 1);
    CHECK(first.scanned == 1);
    CHECK(first.updated == 1);
    CHECK(first.lastFileId == std::stoi(cover));
    auto second = ms.backfillMp3DurationBatch(first.lastFileId, 1);
    CHECK(second.scanned == 1);
    CHECK(second.updated == 0);
    CHECK(second.lastFileId == std::stoi(junk));
    ms.backfillMp3Durations();

    auto row = [&](const std::string& id) {
        auto r = db.queryOne("SELECT duration_seconds, duration_rev FROM media_metadata "
                             "WHERE file_id = $1", {id});
        REQUIRE(r);
        return std::make_pair(std::stod(r->get("duration_seconds")), r->get("duration_rev"));
    };
    const std::string current = std::to_string(forge::MediaService::kDurationRev);
    auto [coverDur, coverRev] = row(cover);
    CHECK(coverDur == Approx(60.0).margin(0.05));  // was 0 or a false sync before
    CHECK(coverRev == current);
    auto [junkDur, junkRev] = row(junk);
    CHECK(junkDur == Approx(12.5));                 // value kept
    CHECK(junkRev == current);                      // but not re-read every start
    auto [goneDur, goneRev] = row(gone);
    CHECK(goneDur == Approx(12.5));
    CHECK(goneRev == "0");                          // retried once the file is back

    db.execute("DELETE FROM users WHERE username = '_mp3big_user'");
    std::filesystem::remove_all(dir);
}

TEST_CASE("Mp3Duration: MP3 MIME aliases", "[media][unit]") {
    for (const char* m : {"audio/mpeg", "audio/mp3", "audio/x-mpeg", "audio/mpeg3", "AUDIO/MP3"}) {
        CHECK(forge::mp3::isMp3MimeType(m));
    }
    for (const char* m : {"audio/ogg", "audio/mp4", "audio/mpeg4-generic", "", "audio/"}) {
        CHECK_FALSE(forge::mp3::isMp3MimeType(m));
    }
}

TEST_CASE("Mp3Duration: crafted Xing byte count cannot overflow the bitrate", "[media][unit]") {
    // MPEG1 Layer I, 448 kbps, 48 kHz, stereo: 448-byte frames of 384 samples.
    // One frame (8 ms) claiming 4 GiB of audio would be ~4.3e12 kbps.
    std::vector<uint8_t> v(2048, 0x00);
    auto putLayer1 = [&](size_t at) {
        v[at] = 0xFF;
        v[at + 1] = 0xFF;     // MPEG1, Layer I, no CRC
        v[at + 2] = 0xE4;     // bitrate idx 14 (448 kbps), 48 kHz
        v[at + 3] = 0x00;
    };
    putLayer1(0);
    std::memcpy(&v[4 + 32], "Xing", 4);
    putBE32(v, 4 + 32 + 4, 0x3);
    putBE32(v, 4 + 32 + 8, 1);
    putBE32(v, 4 + 32 + 12, 0xFFFFFFFFu);
    putLayer1(448);

    auto est = forge::mp3::estimateDuration(v.data(), v.size(), 1'000'000);
    REQUIRE(est);
    CHECK(est->durationSeconds == Approx(0.008));
    CHECK(est->bitrateKbps > 0);
    CHECK(est->bitrateKbps <= forge::mp3::kMaxBitrateKbps);

    // Same with no byte count: a huge stream size behind a one-frame header.
    putBE32(v, 4 + 32 + 4, 0x1);
    est = forge::mp3::estimateDuration(v.data(), v.size(), int64_t{1} << 40);
    REQUIRE(est);
    CHECK(est->bitrateKbps > 0);
    CHECK(est->bitrateKbps <= forge::mp3::kMaxBitrateKbps);
}

TEST_CASE("Media: MP3 MIME aliases get a duration on upload and in the backfill",
          "[media][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    auto cfg = makeTestDbConfig();
    forge::Database db(cfg);

    db.execute("DELETE FROM users WHERE username = '_mp3alias_user'");
    db.execute("INSERT INTO users (username, email, password_hash, role) "
               "VALUES ('_mp3alias_user', '_mp3alias_user@test.com', 'x', 'member')");
    auto u = db.queryOne("SELECT id FROM users WHERE username = '_mp3alias_user'");
    REQUIRE(u);
    const std::string userId = u->get("id");

    const std::string dir = "/tmp/forge_test_mp3alias";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string path = dir + "/low.mp3";
    writeBytes(path, lowBitrateInfoStream(2297, 240000));

    auto addFile = [&](const std::string& mime) {
        auto f = db.queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'low.mp3', $2, $3, 240000) RETURNING id",
            {userId, path, mime});
        REQUIRE(f);
        return f->get("id");
    };
    auto duration = [&](const std::string& id) {
        auto r = db.queryOne("SELECT duration_seconds, duration_rev FROM media_metadata "
                             "WHERE file_id = $1", {id});
        REQUIRE(r);
        return std::make_pair(std::stod(r->get("duration_seconds")), r->get("duration_rev"));
    };

    forge::FileService fs(db, dir);
    forge::MediaService ms(db, fs, dir);

    // Upload path: a client that labels the file audio/mp3.
    const std::string uploaded = addFile("audio/mp3");
    ms.extractAndStore(std::stoi(uploaded), std::stoi(userId), path, "audio/mp3");
    CHECK(duration(uploaded).first == Approx(60.0).margin(0.05));

    // Backfill path: a row stored under audio/x-mpeg by the previous revision,
    // which skipped the estimate for anything but exact "audio/mpeg".
    const std::string old = addFile("audio/x-mpeg");
    db.execute("INSERT INTO media_metadata (file_id, duration_seconds, codec, bitrate, duration_rev) "
               "VALUES ($1, 0, 'audio/x-mpeg', 0, $2)",
               {old, std::to_string(forge::MediaService::kDurationRev - 1)});
    auto batch = ms.backfillMp3DurationBatch(std::stoi(old) - 1, 1);
    CHECK(batch.scanned == 1);
    CHECK(batch.updated == 1);
    auto [oldDur, oldRev] = duration(old);
    CHECK(oldDur == Approx(60.0).margin(0.05));
    CHECK(oldRev == std::to_string(forge::MediaService::kDurationRev));

    db.execute("DELETE FROM users WHERE username = '_mp3alias_user'");
    std::filesystem::remove_all(dir);
}
