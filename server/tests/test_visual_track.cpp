#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include <sodium.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include "core/Server.h"
#include "db/Database.h"
#include "services/FileService.h"
#include "services/VisualTrackService.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/VisualTrack.h"

#include "test_helpers.h"
#include "http_test_helpers.h"
#include "test_ports.h"

using namespace forge::test;
using Catch::Approx;
namespace visual = forge::visual;

namespace {

constexpr double kTestPi = 3.14159265358979323846;

std::vector<int16_t> sine(double hz, double seconds, int rate = visual::kSampleRate,
                          double amplitude = 0.5) {
    size_t n = static_cast<size_t>(seconds * rate);
    std::vector<int16_t> out(n);
    for (size_t i = 0; i < n; ++i) {
        double v = amplitude * std::sin(2.0 * kTestPi * hz * static_cast<double>(i) / rate);
        out[i] = static_cast<int16_t>(std::lround(v * 32767.0));
    }
    return out;
}

// Index of the loudest band in frame f.
int loudestBand(const visual::Track& t, size_t f) {
    auto begin = t.frames.begin() + static_cast<std::ptrdiff_t>(f * visual::kBands);
    return static_cast<int>(std::max_element(begin, begin + visual::kBands) - begin);
}

// Band whose bin range contains `hz`.
int bandFor(double hz) {
    const double binHz = static_cast<double>(visual::kSampleRate) / visual::kFftSize;
    int bin = static_cast<int>(std::lround(hz / binHz));
    const auto& ranges = visual::bandRanges();
    for (size_t b = 0; b < ranges.size(); ++b) {
        if (bin >= ranges[b].lo && bin <= ranges[b].hi) return static_cast<int>(b);
    }
    return -1;
}

void writeWav(const std::string& path, const std::vector<int16_t>& pcm, int rate) {
    std::ofstream f(path, std::ios::binary);
    auto put32 = [&](uint32_t v) { for (int i = 0; i < 4; ++i) f.put(static_cast<char>((v >> (8 * i)) & 0xFF)); };
    auto put16 = [&](uint16_t v) { f.put(static_cast<char>(v & 0xFF)); f.put(static_cast<char>(v >> 8)); };
    uint32_t dataBytes = static_cast<uint32_t>(pcm.size() * 2);
    f.write("RIFF", 4); put32(36 + dataBytes); f.write("WAVE", 4);
    f.write("fmt ", 4); put32(16); put16(1); put16(1);
    put32(static_cast<uint32_t>(rate)); put32(static_cast<uint32_t>(rate * 2)); put16(2); put16(16);
    f.write("data", 4); put32(dataBytes);
    for (int16_t s : pcm) put16(static_cast<uint16_t>(s));
}

std::string base64Decode(const std::string& in) {
    std::string out(in.size(), '\0');
    size_t len = 0;
    if (sodium_base642bin(reinterpret_cast<unsigned char*>(out.data()), out.size(), in.c_str(),
                          in.size(), nullptr, &len, nullptr,
                          sodium_base64_VARIANT_ORIGINAL) != 0) {
        return "<invalid>";
    }
    out.resize(len);
    return out;
}

bool waitIdle(const forge::VisualTrackService& svc, int maxMs = 15000) {
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxMs);
    while (std::chrono::steady_clock::now() < deadline) {
        if (svc.idle()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    return svc.idle();
}

} // namespace

// ─── Pure math ───────────────────────────────────────────────

TEST_CASE("VisualTrack: FFT finds a pure tone's bin", "[visual][unit]") {
    const size_t n = 64;
    std::vector<std::complex<float>> a(n);
    for (size_t i = 0; i < n; ++i) {
        a[i] = {static_cast<float>(std::cos(2.0 * kTestPi * 5.0 * static_cast<double>(i) / n)), 0.0f};
    }
    visual::fft(a);
    CHECK(static_cast<double>(std::abs(a[5])) == Approx(32.0).margin(1e-3));
    CHECK(static_cast<double>(std::abs(a[59])) == Approx(32.0).margin(1e-3));
    CHECK(std::abs(a[4]) < 1e-3f);
    CHECK(std::abs(a[0]) < 1e-3f);

    std::vector<std::complex<float>> impulse(8, {0.0f, 0.0f});
    impulse[0] = {1.0f, 0.0f};
    visual::fft(impulse);
    for (auto& v : impulse) CHECK(static_cast<double>(std::abs(v)) == Approx(1.0).margin(1e-6));
}

TEST_CASE("VisualTrack: band ranges are ordered with at least one bin each", "[visual][unit]") {
    const auto& r = visual::bandRanges();
    REQUIRE(r.size() == static_cast<size_t>(visual::kBands));
    for (size_t b = 0; b < r.size(); ++b) {
        CHECK(r[b].lo >= 1);
        CHECK(r[b].hi >= r[b].lo);
        CHECK(r[b].hi <= visual::kFftSize / 2);
        if (b > 0) CHECK(r[b].lo > r[b - 1].hi - 1);
    }
}

TEST_CASE("VisualTrack: 100 Hz sine lands in a low band", "[visual][unit]") {
    auto pcm = sine(100.0, 2.0);
    auto t = visual::analyze(pcm.data(), pcm.size());
    REQUIRE(t.frameCount == 40);
    int band = loudestBand(t, 20);
    CHECK(band == bandFor(100.0));
    CHECK(band <= 3);
    CHECK(t.frames[20 * visual::kBands + static_cast<size_t>(band)] == 255);
}

TEST_CASE("VisualTrack: 5 kHz sine lands in a high band", "[visual][unit]") {
    auto pcm = sine(5000.0, 2.0);
    auto t = visual::analyze(pcm.data(), pcm.size());
    int band = loudestBand(t, 20);
    CHECK(band == bandFor(5000.0));
    CHECK(band >= 12);
    // Far-away low bands are well below the peak.
    CHECK(t.frames[20 * visual::kBands + 0] < 64);
}

TEST_CASE("VisualTrack: silence is all zeros", "[visual][unit]") {
    std::vector<int16_t> pcm(static_cast<size_t>(visual::kSampleRate), 0);
    auto t = visual::analyze(pcm.data(), pcm.size());
    CHECK(t.frameCount == 20);
    REQUIRE(t.frames.size() == 20u * visual::kBands);
    CHECK(std::all_of(t.frames.begin(), t.frames.end(), [](uint8_t v) { return v == 0; }));
}

TEST_CASE("VisualTrack: frame count is ceil(samples / hop) = duration * fps", "[visual][unit]") {
    for (size_t n : {size_t(0), size_t(1), size_t(1200), size_t(1201), size_t(12345),
                     size_t(24000 * 3), size_t(24000 * 3 + 1)}) {
        std::vector<int16_t> pcm(n, 100);
        auto t = visual::analyze(pcm.data(), pcm.size());
        CHECK(t.frameCount == (n + 1199) / 1200);
        CHECK(t.frames.size() == t.frameCount * static_cast<size_t>(visual::kBands));
        CHECK(t.durationSeconds == Approx(static_cast<double>(n) / 24000.0));
    }
}

TEST_CASE("VisualTrack: streaming in odd chunks matches one-shot analysis", "[visual][unit]") {
    auto pcm = sine(440.0, 1.5);
    auto whole = visual::analyze(pcm.data(), pcm.size());

    visual::Analyzer a;
    size_t off = 0, step = 1;
    while (off < pcm.size()) {
        size_t take = std::min(step, pcm.size() - off);
        a.push(pcm.data() + off, take);
        off += take;
        step = step * 3 + 7;
        if (step > 40000) step = 333;
    }
    a.finish();
    CHECK(a.frameCount() == whole.frameCount);
    CHECK(visual::normalize(a.bandDb()) == whole.frames);
}

TEST_CASE("VisualTrack: frame cap stops at two hours", "[visual][unit]") {
    // The default cap is two hours; the cap logic is exercised with a short cap
    // (analysing 2 h of PCM costs minutes under ASan).
    CHECK(visual::kMaxFrames == static_cast<size_t>(visual::kFps) * 7200);
    CHECK(visual::Analyzer().maxFrames() == visual::kMaxFrames);
    CHECK(visual::Analyzer(visual::kMaxFrames + 100).maxFrames() == visual::kMaxFrames);

    const size_t cap = 10 * static_cast<size_t>(visual::kFps);  // 10 s
    visual::Analyzer a(cap);
    std::vector<int16_t> chunk(static_cast<size_t>(visual::kSampleRate) * 3, 0);  // 3 s
    int pushes = 0;
    while (a.push(chunk.data(), chunk.size())) {
        if (++pushes > 20) break;
    }
    CHECK(pushes == 3);                       // 3 + 3 + 3 s fit, the 4th crosses 10 s
    CHECK_FALSE(a.push(chunk.data(), chunk.size()));  // further input ignored
    a.finish();
    CHECK(a.capped());
    CHECK(a.frameCount() == cap);
    CHECK(a.durationSeconds() == Approx(10.0));
    CHECK(a.sampleCount() == cap * visual::kHop);
}

TEST_CASE("VisualTrack: normalisation maps peak to 255 over a 60 dB range", "[visual][unit]") {
    std::vector<float> db = {-10.0f, -40.0f, -70.0f, -90.0f, -150.0f};
    auto out = visual::normalize(db);
    CHECK(out[0] == 255);
    CHECK(out[1] == 128);   // halfway: 127.5 rounds up
    CHECK(out[2] == 0);     // exactly peak - 60
    CHECK(out[3] == 0);     // below range: clamped
    CHECK(out[4] == 0);     // silence
    CHECK(visual::normalize({-120.0f, -130.0f}) == std::vector<uint8_t>{0, 0});
    CHECK(visual::normalize({}).empty());
}

TEST_CASE("VisualTrack: cache encode/decode round trip and rejection", "[visual][unit]") {
    visual::Track t;
    t.frameCount = 3;
    t.durationSeconds = 0.125;
    for (int i = 0; i < 3 * visual::kBands; ++i) t.frames.push_back(static_cast<uint8_t>(i * 5));
    auto bytes = visual::encodeCache(t);
    CHECK(bytes.size() == visual::kHeaderSize + 48);
    auto back = visual::decodeCache(bytes);
    REQUIRE(back);
    CHECK(back->frameCount == 3);
    CHECK(back->durationSeconds == Approx(0.125));
    CHECK(back->frames == t.frames);

    CHECK_FALSE(visual::decodeCache(""));
    CHECK_FALSE(visual::decodeCache(bytes.substr(0, bytes.size() - 1)));
    std::string badMagic = bytes;
    badMagic[0] = 'X';
    CHECK_FALSE(visual::decodeCache(badMagic));
    CHECK(visual::cachePath("/s", 42) == "/s/visual/42.v1.bin");
}

// ─── ffmpeg process handling ─────────────────────────────────

TEST_CASE("VisualTrack: decode kills a hung decoder on timeout and on stop", "[visual][unit]") {
    const std::string dir = "/tmp/forge_test_visual_hang";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string fake = dir + "/fake-ffmpeg";
    { std::ofstream f(fake); f << "#!/bin/sh\nexec sleep 30\n"; }
    chmod(fake.c_str(), 0755);

    std::atomic<bool> stop{false};
    auto t0 = std::chrono::steady_clock::now();
    auto r = forge::VisualTrackService::decode(fake, "/dev/null", stop, 1);
    auto elapsed = std::chrono::steady_clock::now() - t0;
    CHECK_FALSE(r.ok);
    CHECK_FALSE(r.aborted);
    CHECK(r.error.find("timed out") != std::string::npos);
    CHECK(elapsed < std::chrono::seconds(5));

    stop = true;
    auto r2 = forge::VisualTrackService::decode(fake, "/dev/null", stop, 60);
    CHECK_FALSE(r2.ok);
    CHECK(r2.aborted);

    stop = false;
    auto r3 = forge::VisualTrackService::decode(dir + "/does-not-exist", "/dev/null", stop, 5);
    CHECK_FALSE(r3.ok);
    CHECK_FALSE(r3.aborted);

    std::filesystem::remove_all(dir);
}

TEST_CASE("VisualTrack: decode does not hang on a decoder that closes stdout but keeps running",
          "[visual][unit]") {
    const std::string dir = "/tmp/forge_test_visual_lingering";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string fake = dir + "/fake-ffmpeg";
    // EOF on the pipe right away, but the process lives on for 30 s.
    { std::ofstream f(fake); f << "#!/bin/sh\nexec >&-\nexec sleep 30\n"; }
    chmod(fake.c_str(), 0755);

    std::atomic<bool> stop{false};
    auto t0 = std::chrono::steady_clock::now();
    auto r = forge::VisualTrackService::decode(fake, "/dev/null", stop, 60);
    auto elapsed = std::chrono::steady_clock::now() - t0;
    CHECK_FALSE(r.ok);
    CHECK_FALSE(r.aborted);
    CHECK(r.error.find("ffmpeg failed") != std::string::npos);
    CHECK(elapsed < std::chrono::seconds(forge::VisualTrackService::kReapGraceSeconds + 5));

    std::filesystem::remove_all(dir);
}

TEST_CASE("VisualTrack: decode keeps the frames up to the cap and kills the decoder",
          "[visual][unit]") {
    const std::string dir = "/tmp/forge_test_visual_endless";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string fake = dir + "/fake-ffmpeg";
    // An endless stream of silence: only the cap can end this decode.
    { std::ofstream f(fake); f << "#!/bin/sh\nexec cat /dev/zero\n"; }
    chmod(fake.c_str(), 0755);

    std::atomic<bool> stop{false};
    const size_t cap = 2 * static_cast<size_t>(visual::kFps);
    auto t0 = std::chrono::steady_clock::now();
    auto r = forge::VisualTrackService::decode(fake, "/dev/null", stop, 30, cap);
    CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(10));
    REQUIRE(r.ok);
    CHECK(r.track.frameCount == cap);
    CHECK(r.track.durationSeconds == Approx(2.0));
    CHECK(r.track.frames.size() == cap * visual::kBands);

    std::filesystem::remove_all(dir);
}

TEST_CASE("VisualTrack: decode timeout grows with input size, capped", "[visual][unit]") {
    using S = forge::VisualTrackService;
    constexpr int64_t MiB = 1024 * 1024;
    CHECK(S::timeoutForBytes(0) == S::kTimeoutSeconds);
    CHECK(S::timeoutForBytes(-5) == S::kTimeoutSeconds);
    CHECK(S::timeoutForBytes(1) == S::kTimeoutSeconds + S::kTimeoutSecondsPerMiB);
    CHECK(S::timeoutForBytes(10 * MiB) == S::kTimeoutSeconds + 10 * S::kTimeoutSecondsPerMiB);
    CHECK(S::timeoutForBytes(10 * MiB + 1) == S::kTimeoutSeconds + 11 * S::kTimeoutSecondsPerMiB);
    // A 2-hour 128 kbps MP3 (~110 MiB) gets well past the old flat 120 s.
    CHECK(S::timeoutForBytes(110 * MiB) == S::kTimeoutSeconds + 110 * S::kTimeoutSecondsPerMiB);
    CHECK(S::timeoutForBytes(1024 * MiB) == S::kMaxTimeoutSeconds);
    CHECK(S::timeoutForBytes(INT64_MAX) == S::kMaxTimeoutSeconds);
}

// ─── Service (DB) ────────────────────────────────────────────

namespace {

struct VisualDbFixture {
    std::unique_ptr<forge::Database> db;
    std::string dir = "/tmp/forge_test_visual_storage";
    int userA = 0;
    int userB = 0;
    int audioId = 0;
    int textId = 0;

    VisualDbFixture() {
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        auto cfg = makeTestDbConfig();
        db = std::make_unique<forge::Database>(cfg);
        cleanup();
        std::filesystem::remove_all(dir);
        std::filesystem::create_directories(dir + "/files");

        db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                    "('_vistest_a', '_vistest_a@test.com', 'x', 'member'), "
                    "('_vistest_b', '_vistest_b@test.com', 'x', 'member')");
        userA = db->queryOne("SELECT id FROM users WHERE username = '_vistest_a'")->getInt("id");
        userB = db->queryOne("SELECT id FROM users WHERE username = '_vistest_b'")->getInt("id");

        // 2 s of 1 kHz at 44.1 kHz so ffmpeg has to resample to 24 kHz.
        const std::string wav = dir + "/files/tone.wav";
        writeWav(wav, sine(1000.0, 2.0, 44100), 44100);
        const std::string txt = dir + "/files/notes.txt";
        { std::ofstream f(txt); f << "not audio"; }

        audioId = db->queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'tone.wav', $2, 'audio/wav', $3) RETURNING id",
            {std::to_string(userA), wav,
             std::to_string(std::filesystem::file_size(wav))})->getInt("id");
        textId = db->queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'notes.txt', $2, 'text/plain', 9) RETURNING id",
            {std::to_string(userA), txt})->getInt("id");
    }

    ~VisualDbFixture() {
        cleanup();
        std::filesystem::remove_all(dir);
    }

    void cleanup() {
        db->executeRaw("DELETE FROM activity_log WHERE user_id IN "
                       "(SELECT id FROM users WHERE username LIKE '_vistest_%')");
        db->executeRaw("DELETE FROM files WHERE owner_id IN "
                       "(SELECT id FROM users WHERE username LIKE '_vistest_%')");
        db->executeRaw("DELETE FROM users WHERE username LIKE '_vistest_%'");
    }
};

} // namespace

TEST_CASE("VisualTrack: decode never follows network URLs in an uploaded playlist",
          "[visual][unit]") {
    // Regression guard for the -protocol_whitelist argument. ffmpeg 5.1/6.1
    // refuse this on their own too, so it also catches a build that doesn't.
    // A listening socket nobody should connect to.
    int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    REQUIRE(listener >= 0);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    REQUIRE(bind(listener, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
    REQUIRE(listen(listener, 4) == 0);
    socklen_t len = sizeof(addr);
    REQUIRE(getsockname(listener, reinterpret_cast<sockaddr*>(&addr), &len) == 0);
    const int port = ntohs(addr.sin_port);

    const std::string dir = "/tmp/forge_test_visual_ssrf";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
    const std::string playlist = dir + "/upload.m3u8";
    {
        std::ofstream f(playlist);
        f << "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n"
          << "http://127.0.0.1:" << port << "/segment.ts\n#EXT-X-ENDLIST\n";
    }

    std::atomic<bool> stop{false};
    auto r = forge::VisualTrackService::decode("ffmpeg", playlist, stop, 20);
    CHECK_FALSE(r.ok);

    pollfd pfd{listener, POLLIN, 0};
    CHECK(poll(&pfd, 1, 0) == 0);  // no pending connection from ffmpeg

    close(listener);
    std::filesystem::remove_all(dir);
}

TEST_CASE("VisualTrackService: access, preparation, cache and delete", "[visual][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    VisualDbFixture fx;
    forge::FileService fs(*fx.db, fx.dir);
    forge::VisualTrackService svc(fs, fx.dir, "ffmpeg");

    SECTION("non-audio file is a bad request") {
        auto r = svc.getVisualTrack(fx.userA, fx.textId);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::BadRequest);
    }
    SECTION("another user's file is not found") {
        auto r = svc.getVisualTrack(fx.userB, fx.audioId);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::NotFound);
        auto missing = svc.getVisualTrack(fx.userA, 999999999);
        REQUIRE(missing.isErr());
        CHECK(missing.error().code == forge::ErrorCode::NotFound);
        CHECK(svc.idle());  // nothing was queued
    }
    SECTION("prepared in the background, then served from cache") {
        auto first = svc.getVisualTrack(fx.userA, fx.audioId);
        REQUIRE(first.isErr());
        CHECK(first.error().code == forge::ErrorCode::ServiceUnavailable);
        CHECK(first.error().message == forge::VisualTrackService::kPreparingMessage);
        CHECK(first.error().retryAfterSeconds ==
              forge::VisualTrackService::kPreparingRetryAfterSeconds);

        // Repeat while pending: still "being prepared", and deduped.
        auto again = svc.getVisualTrack(fx.userA, fx.audioId);
        if (again.isErr()) {
            CHECK(again.error().message == forge::VisualTrackService::kPreparingMessage);
        }

        REQUIRE(waitIdle(svc));
        auto r = svc.getVisualTrack(fx.userA, fx.audioId);
        REQUIRE(r.isOk());
        const auto& j = r.value();
        CHECK(j["file_id"].get<int>() == fx.audioId);
        CHECK(j["version"].get<int>() == 1);
        CHECK(j["fps"].get<int>() == 20);
        CHECK(j["bands"].get<int>() == 16);
        int frameCount = j["frame_count"].get<int>();
        CHECK(frameCount >= 39);
        CHECK(frameCount <= 41);
        CHECK(j["duration_seconds"].get<double>() == Approx(2.0).margin(0.05));
        auto bytes = base64Decode(j["frames"].get<std::string>());
        REQUIRE(bytes.size() == static_cast<size_t>(frameCount) * 16);
        // 1 kHz tone: the loudest band mid-track is the 1 kHz band at full scale.
        size_t mid = static_cast<size_t>(frameCount / 2) * 16;
        auto it = std::max_element(bytes.begin() + static_cast<std::ptrdiff_t>(mid),
                                   bytes.begin() + static_cast<std::ptrdiff_t>(mid + 16),
                                   [](char a, char b) {  // bytes are unsigned levels
                                       return static_cast<unsigned char>(a) <
                                              static_cast<unsigned char>(b);
                                   });
        CHECK(static_cast<int>(it - (bytes.begin() + static_cast<std::ptrdiff_t>(mid))) ==
              bandFor(1000.0));
        CHECK(static_cast<unsigned char>(*it) == 255);

        const std::string cache = visual::cachePath(fx.dir, fx.audioId);
        CHECK(std::filesystem::exists(cache));
        // No leftover temp files next to the cache.
        int entries = 0;
        for (auto& e : std::filesystem::directory_iterator(fx.dir + "/visual")) { (void)e; ++entries; }
        CHECK(entries == 1);

        // Deleting the file removes its cached visual track.
        CHECK(fs.deleteFile(fx.audioId, fx.userA));
        CHECK_FALSE(std::filesystem::exists(cache));
    }
}

TEST_CASE("VisualTrackService: a database failure is an internal error, not 404",
          "[visual][unit]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config cfg;               // no db_connection: every query throws
    cfg.set("db_acquire_timeout_ms", "1");
    forge::Database db(cfg);
    forge::FileService fs(db, "/tmp/forge_test_visual_nodb");
    forge::VisualTrackService svc(fs, "/tmp/forge_test_visual_nodb", "ffmpeg");

    auto r = svc.getVisualTrack(1, 1);
    REQUIRE(r.isErr());
    CHECK(r.error().code == forge::ErrorCode::Internal);
    CHECK(svc.idle());
}

TEST_CASE("VisualTrackService: missing ffmpeg reports unavailable and caches the failure",
          "[visual][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    VisualDbFixture fx;
    forge::FileService fs(*fx.db, fx.dir);
    forge::VisualTrackService svc(fs, fx.dir, "/nonexistent/bin/ffmpeg");

    auto first = svc.getVisualTrack(fx.userA, fx.audioId);
    REQUIRE(first.isErr());
    CHECK(first.error().message == forge::VisualTrackService::kPreparingMessage);
    REQUIRE(waitIdle(svc));

    for (int i = 0; i < 2; ++i) {
        auto r = svc.getVisualTrack(fx.userA, fx.audioId);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::ServiceUnavailable);
        CHECK(r.error().message == forge::VisualTrackService::kUnavailableMessage);
        CHECK(r.error().retryAfterSeconds == 0);  // no Retry-After: don't retry
        CHECK(svc.idle());  // failure is cached: nothing re-queued
    }
    CHECK_FALSE(std::filesystem::exists(visual::cachePath(fx.dir, fx.audioId)));
}

TEST_CASE("VisualTrackService: stop() with work queued joins promptly", "[visual][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    VisualDbFixture fx;
    forge::FileService fs(*fx.db, fx.dir);
    auto svc = std::make_unique<forge::VisualTrackService>(fs, fx.dir, "ffmpeg");
    auto r = svc->getVisualTrack(fx.userA, fx.audioId);
    CHECK(r.isErr());
    auto t0 = std::chrono::steady_clock::now();
    svc.reset();  // dtor stops + joins the worker (killing ffmpeg if it is running)
    CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(5));
}

namespace {

// A fake ffmpeg script in `dir`; returns its path.
std::string writeFakeFfmpeg(const std::string& dir, const std::string& body) {
    const std::string fake = dir + "/fake-ffmpeg";
    { std::ofstream f(fake); f << "#!/bin/sh\n" << body << "\n"; }
    chmod(fake.c_str(), 0755);
    return fake;
}

int addAudioRow(forge::Database& db, int ownerId, const std::string& path) {
    return db.queryOne(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'tone.wav', $2, 'audio/wav', 1) RETURNING id",
        {std::to_string(ownerId), path})->getInt("id");
}

} // namespace

TEST_CASE("VisualTrackService: per-user queue cap answers 'being prepared' with a longer Retry-After",
          "[visual][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    VisualDbFixture fx;
    forge::FileService fs(*fx.db, fx.dir);
    // The first job never finishes, so everything after it stays queued.
    const std::string fake = writeFakeFfmpeg(fx.dir, "exec sleep 30");
    auto svc = std::make_unique<forge::VisualTrackService>(fs, fx.dir, fake);
    const std::string wav = fx.dir + "/files/tone.wav";
    using S = forge::VisualTrackService;

    std::vector<int> ids;
    for (size_t i = 0; i < S::kMaxQueuedPerUser + 2; ++i) {
        ids.push_back(addAudioRow(*fx.db, fx.userA, wav));
    }
    for (size_t i = 0; i < S::kMaxQueuedPerUser; ++i) {
        auto r = svc->getVisualTrack(fx.userA, ids[i]);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::ServiceUnavailable);
        CHECK(r.error().message == S::kPreparingMessage);
        CHECK(r.error().retryAfterSeconds == S::kPreparingRetryAfterSeconds);
    }
    // Over the cap: same 503 "being prepared" clients already retry on, but not queued.
    for (size_t i = S::kMaxQueuedPerUser; i < ids.size(); ++i) {
        auto r = svc->getVisualTrack(fx.userA, ids[i]);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::ServiceUnavailable);
        CHECK(r.error().message == S::kPreparingMessage);
        CHECK(r.error().retryAfterSeconds == S::kQueueFullRetryAfterSeconds);
    }
    // A file that is already queued still reports the normal preparing answer.
    auto again = svc->getVisualTrack(fx.userA, ids[1]);
    REQUIRE(again.isErr());
    CHECK(again.error().retryAfterSeconds == S::kPreparingRetryAfterSeconds);

    // Another user is not blocked by user A's backlog.
    const int bFile = addAudioRow(*fx.db, fx.userB, wav);
    auto b = svc->getVisualTrack(fx.userB, bFile);
    REQUIRE(b.isErr());
    CHECK(b.error().message == S::kPreparingMessage);
    CHECK(b.error().retryAfterSeconds == S::kPreparingRetryAfterSeconds);

    auto t0 = std::chrono::steady_clock::now();
    svc.reset();
    CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(5));
}

TEST_CASE("VisualTrackService: deleting a file mid-decode leaves no cache behind",
          "[visual][db]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    VisualDbFixture fx;
    forge::FileService fs(*fx.db, fx.dir);
    // Slow decoder: 2 s of 24 kHz mono silence after a 1 s pause.
    const std::string fake = writeFakeFfmpeg(fx.dir, "sleep 1\nexec head -c 96000 /dev/zero");
    forge::VisualTrackService svc(fs, fx.dir, fake);

    SECTION("while the worker is decoding it") {
        auto r = svc.getVisualTrack(fx.userA, fx.audioId);
        REQUIRE(r.isErr());
        std::this_thread::sleep_for(std::chrono::milliseconds(300));  // worker picked it up
        REQUIRE_FALSE(svc.idle());
        CHECK(fs.deleteFile(fx.audioId, fx.userA));
    }
    SECTION("while it is still queued behind another file") {
        const int other = addAudioRow(*fx.db, fx.userA, fx.dir + "/files/tone.wav");
        REQUIRE(svc.getVisualTrack(fx.userA, other).isErr());
        REQUIRE(svc.getVisualTrack(fx.userA, fx.audioId).isErr());
        CHECK(fs.deleteFile(fx.audioId, fx.userA));
    }
    REQUIRE(waitIdle(svc));
    CHECK_FALSE(std::filesystem::exists(visual::cachePath(fx.dir, fx.audioId)));
    // No stray temp file either.
    std::error_code ec;
    for (auto& e : std::filesystem::directory_iterator(fx.dir + "/visual", ec)) {
        CHECK(e.path().filename().string().find(std::to_string(fx.audioId) + ".") != 0);
    }
}

// ─── HTTP endpoint ───────────────────────────────────────────

namespace {

std::string visualRequest(int fileId, const std::string& token) {
    std::string req = "GET /api/v1/media/" + std::to_string(fileId) + "/visual HTTP/1.1\r\n"
                      "Host: localhost\r\n";
    if (!token.empty()) req += "Authorization: Bearer " + token + "\r\n";
    req += "Connection: close\r\n\r\n";
    return req;
}

std::string httpLogin(const std::string& username) {
    std::string body = R"({"username_or_email":")" + username + R"(","password":"VisualPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                      "Content-Type: application/json\r\nContent-Length: " +
                      std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
    auto resp = send_http_request(VISUAL_TEST_PORT, req);
    if (get_response_status(resp) != 200) return "";
    return forge::Json::parse(get_response_body(resp))["access_token"].get<std::string>();
}

} // namespace

TEST_CASE("Visual endpoint: GET /api/v1/media/:id/visual", "[visual][integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureCryptoInit();
    VisualDbFixture fx;
    std::string hash = forge::Crypto::hashPassword("VisualPass123!");
    fx.db->execute("UPDATE users SET password_hash = $1 WHERE username LIKE '_vistest_%'", {hash});

    const std::string confPath = "/tmp/forge_test_visual_server.conf";
    const std::string distDir = "/tmp/forge_test_dist_visual";
    const std::string noMig = "/tmp/forge_no_migrations_visual";
    std::filesystem::create_directories(distDir);
    { std::ofstream f(distDir + "/index.html"); f << "<html></html>"; }
    std::filesystem::create_directories(noMig);
    {
        std::ofstream f(confPath);
        f << "port=" << VISUAL_TEST_PORT << "\n"
          << "listen_address=127.0.0.1\n"
          << "connection_timeout_seconds=10\n"
          << "max_connections=10\n"
          << "frontend_dist_path=" << distDir << "\n"
          << "storage_path=" << fx.dir << "\n"
          << "db_connection=" << TEST_DB_CONN << "\n"
          << "db_pool_size=2\n"
          << "jwt_secret=test_jwt_secret_visual\n"
          << "jwt_access_ttl_seconds=900\n"
          << "jwt_refresh_ttl_seconds=604800\n"
          << "migrations_path=" << noMig << "\n"
          << "log_level=error\n"
          << "general_rate_limit_max=10000\n"
          << "general_rate_limit_refill=1000\n"
          << "auth_rate_limit_max=1000\n"
          << "auth_rate_limit_refill=100\n"
          << "ffmpeg_path=ffmpeg\n";
    }

    auto config = forge::Config::load(confPath);
    auto server = std::make_unique<forge::Server>(config);
    std::thread serverThread([&] { server->run(); });
    ServerThreadGuard serverGuard([&] { server->shutdown(); }, serverThread);
    REQUIRE(wait_for_server(VISUAL_TEST_PORT));

    std::string tokenA = httpLogin("_vistest_a");
    std::string tokenB = httpLogin("_vistest_b");
    REQUIRE_FALSE(tokenA.empty());
    REQUIRE_FALSE(tokenB.empty());

    CHECK(get_response_status(send_http_request(VISUAL_TEST_PORT, visualRequest(fx.audioId, ""))) == 401);
    CHECK(get_response_status(send_http_request(VISUAL_TEST_PORT, visualRequest(fx.audioId, tokenB))) == 404);
    CHECK(get_response_status(send_http_request(VISUAL_TEST_PORT, visualRequest(fx.textId, tokenA))) == 400);

    auto first = send_http_request(VISUAL_TEST_PORT, visualRequest(fx.audioId, tokenA));
    CHECK(get_response_status(first) == 503);
    CHECK(first.find("Retry-After: 2\r\n") != std::string::npos);
    CHECK(get_response_body(first).find("Visual track is being prepared") != std::string::npos);

    std::string ok;
    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
    while (std::chrono::steady_clock::now() < deadline) {
        auto resp = send_http_request(VISUAL_TEST_PORT, visualRequest(fx.audioId, tokenA));
        if (get_response_status(resp) == 200) { ok = resp; break; }
        CHECK(get_response_status(resp) == 503);
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    REQUIRE_FALSE(ok.empty());
    auto j = forge::Json::parse(get_response_body(ok));
    CHECK(j["file_id"].get<int>() == fx.audioId);
    CHECK(j["fps"].get<int>() == 20);
    CHECK(j["bands"].get<int>() == 16);
    CHECK(base64Decode(j["frames"].get<std::string>()).size() ==
          static_cast<size_t>(j["frame_count"].get<int>()) * 16);

    server->shutdown();
    serverThread.join();
    server.reset();
    std::filesystem::remove_all(distDir);
    std::filesystem::remove_all(noMig);
    std::filesystem::remove(confPath);
}

TEST_CASE("VisualTrack: ffmpeg never sees forge.env secrets (S-07 check of the S-01 fix)",
          "[visual][unit]") {
    namespace fs = std::filesystem;
    fs::path dir = fs::temp_directory_path() / ("forge-s07-ffmpeg-" + std::to_string(::getpid()));
    fs::create_directories(dir);
    fs::path envOut = dir / "env.txt";
    fs::path fake = dir / "ffmpeg";
    { std::ofstream f(fake); f << "#!/bin/sh\nenv > '" << envOut.string() << "'\nexit 1\n"; }
    fs::permissions(fake, fs::perms::owner_all);
    ::setenv("FORGE_JWT_SECRET", "test-secret-must-not-leak", 1);

    std::atomic<bool> stop{false};
    auto outcome = forge::VisualTrackService::decode(fake.string(), "/dev/null", stop, 10);
    ::unsetenv("FORGE_JWT_SECRET");
    CHECK_FALSE(outcome.ok);
    std::ifstream in(envOut);
    std::string env((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    CHECK_FALSE(env.empty());  // the fake ffmpeg ran
    CHECK(env.find("FORGE_") == std::string::npos);
    CHECK(env.find("must-not-leak") == std::string::npos);
    fs::remove_all(dir);
}
