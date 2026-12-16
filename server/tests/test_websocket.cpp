#include <catch2/catch_test_macros.hpp>
#include <map>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include <sys/socket.h>
#include <unistd.h>

#include "auth/AuthService.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/Middleware.h"
#include "core/RateLimiter.h"
#include "core/WebSocket.h"
#include "db/Database.h"
#include "services/NotificationService.h"
#include "util/Constants.h"
#include "util/Crypto.h"
#include "util/Logger.h"

#include "test_helpers.h"

// ─── Helper: build a masked client frame ────────────────────
static std::string buildMaskedFrame(uint8_t opcode, const std::string& payload,
                                     bool fin = true, uint8_t maskKey[4] = nullptr) {
    std::string frame;

    uint8_t byte0 = opcode;
    if (fin) byte0 |= 0x80;
    frame.push_back(static_cast<char>(byte0));

    uint64_t len = payload.size();
    if (len <= 125) {
        frame.push_back(static_cast<char>(0x80 | len));  // mask bit set
    } else if (len <= 65535) {
        frame.push_back(static_cast<char>(0x80 | 126));
        frame.push_back(static_cast<char>((len >> 8) & 0xFF));
        frame.push_back(static_cast<char>(len & 0xFF));
    } else {
        frame.push_back(static_cast<char>(0x80 | 127));
        for (int i = 7; i >= 0; i--) {
            frame.push_back(static_cast<char>((len >> (i * 8)) & 0xFF));
        }
    }

    // Mask key
    uint8_t defaultMask[4] = {0x37, 0xFA, 0x21, 0x3D};
    uint8_t* mask = maskKey ? maskKey : defaultMask;
    for (int i = 0; i < 4; i++) {
        frame.push_back(static_cast<char>(mask[i]));
    }

    // Masked payload
    for (size_t i = 0; i < payload.size(); i++) {
        frame.push_back(payload[i] ^ static_cast<char>(mask[i % 4]));
    }

    return frame;
}

// ─── SHA-1 ──────────────────────────────────────────────────

TEST_CASE("SHA-1: known test vector (empty string)", "[websocket][crypto]") {
    forge::test::ensureCryptoInit();
    std::string raw = forge::Crypto::sha1Raw("");
    REQUIRE(raw.size() == 20);
    // SHA-1("") = da39a3ee5e6b4b0d3255bfef95601890afd80709
    std::string hex;
    for (char c : raw) {
        char buf[3];
        snprintf(buf, sizeof(buf), "%02x", static_cast<unsigned char>(c));
        hex += buf;
    }
    REQUIRE(hex == "da39a3ee5e6b4b0d3255bfef95601890afd80709");
}

TEST_CASE("SHA-1: known test vector (abc)", "[websocket][crypto]") {
    forge::test::ensureCryptoInit();
    std::string raw = forge::Crypto::sha1Raw("abc");
    REQUIRE(raw.size() == 20);
    std::string hex;
    for (char c : raw) {
        char buf[3];
        snprintf(buf, sizeof(buf), "%02x", static_cast<unsigned char>(c));
        hex += buf;
    }
    REQUIRE(hex == "a9993e364706816aba3e25717850c26c9cd0d89d");
}

// ─── Base64 Encode ──────────────────────────────────────────

TEST_CASE("Base64 encode: known values", "[websocket][crypto]") {
    forge::test::ensureCryptoInit();
    REQUIRE(forge::Crypto::base64Encode("") == "");
    REQUIRE(forge::Crypto::base64Encode("f") == "Zg==");
    REQUIRE(forge::Crypto::base64Encode("fo") == "Zm8=");
    REQUIRE(forge::Crypto::base64Encode("foo") == "Zm9v");
    REQUIRE(forge::Crypto::base64Encode("foobar") == "Zm9vYmFy");
}

// ─── Accept Key (RFC 6455 test vector) ──────────────────────

TEST_CASE("WebSocket accept key: RFC 6455 example key", "[websocket]") {
    forge::test::ensureCryptoInit();
    // Firefox 137+ and websockets v15 use a variant GUID
    std::string result = forge::computeWebSocketAcceptKey("dGhlIHNhbXBsZSBub25jZQ==");
    REQUIRE(result == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
}

// ─── Frame Parser: small text ───────────────────────────────

TEST_CASE("WS parser: small text frame", "[websocket]") {
    std::string payload = "Hello";
    std::string frame = buildMaskedFrame(0x1, payload);

    forge::WebSocketFrameParser parser;
    size_t consumed = parser.feed(frame.data(), frame.size());

    REQUIRE(consumed == frame.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.fin());
    REQUIRE(parser.opcode() == 0x1);
    REQUIRE(parser.payload() == "Hello");
}

// ─── Frame Parser: 16-bit length ────────────────────────────

TEST_CASE("WS parser: 16-bit length payload", "[websocket]") {
    std::string payload(300, 'A');
    std::string frame = buildMaskedFrame(0x1, payload);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == payload);
    REQUIRE(parser.payload().size() == 300);
}

// ─── Frame Parser: 64-bit length ────────────────────────────

TEST_CASE("WS parser: 64-bit length payload", "[websocket]") {
    std::string payload(70000, 'B');
    std::string frame = buildMaskedFrame(0x1, payload);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == payload);
}

// ─── Frame Parser: unmasked rejection ───────────────────────

TEST_CASE("WS parser: rejects unmasked client frame", "[websocket]") {
    // Build an unmasked frame manually
    std::string frame;
    frame.push_back(static_cast<char>(0x81));  // FIN + text
    frame.push_back(static_cast<char>(5));      // length 5, mask bit NOT set
    frame += "Hello";

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isError());
}

// ─── Frame Parser: oversized rejection ──────────────────────

TEST_CASE("WS parser: rejects oversized frame", "[websocket]") {
    // Craft a frame header claiming 64-bit length > 16MB
    std::string frame;
    frame.push_back(static_cast<char>(0x81));       // FIN + text
    frame.push_back(static_cast<char>(0x80 | 127)); // masked + 64-bit length
    // 8 bytes for length: 0x0000000002000000 = 32 MB
    frame.push_back('\0');
    frame.push_back('\0');
    frame.push_back('\0');
    frame.push_back('\0');
    frame.push_back(static_cast<char>(0x02));
    frame.push_back('\0');
    frame.push_back('\0');
    frame.push_back('\0');
    // mask key
    frame += "\x00\x00\x00\x00";

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isError());
}

// ─── Frame Parser: incremental feed ─────────────────────────

TEST_CASE("WS parser: incremental byte-by-byte feed", "[websocket]") {
    std::string payload = "Incremental";
    std::string frame = buildMaskedFrame(0x1, payload);

    forge::WebSocketFrameParser parser;
    for (size_t i = 0; i < frame.size(); i++) {
        parser.feed(frame.data() + i, 1);
        if (parser.isComplete()) break;
    }

    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == "Incremental");
}

// ─── Frame Parser: control frames ───────────────────────────

TEST_CASE("WS parser: ping frame", "[websocket]") {
    std::string payload = "ping!";
    std::string frame = buildMaskedFrame(0x9, payload);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x9);
    REQUIRE(parser.payload() == "ping!");
}

TEST_CASE("WS parser: close frame", "[websocket]") {
    // Close frame with status code 1000
    std::string payload;
    payload.push_back(static_cast<char>(0x03));
    payload.push_back(static_cast<char>(0xE8));
    std::string frame = buildMaskedFrame(0x8, payload);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x8);
    REQUIRE(parser.payload().size() == 2);
}

TEST_CASE("WS parser: pong frame", "[websocket]") {
    std::string frame = buildMaskedFrame(0xA, "");

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0xA);
    REQUIRE(parser.payload().empty());
}

// ─── Frame Builder: text ────────────────────────────────────

TEST_CASE("WS builder: text frame header", "[websocket]") {
    std::string frame = forge::ws::buildTextFrame("Hi");

    REQUIRE(frame.size() == 4);  // 2 header + 2 payload
    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x81);  // FIN + text
    REQUIRE(static_cast<uint8_t>(frame[1]) == 2);      // length 2, no mask
    REQUIRE(frame.substr(2) == "Hi");
}

// ─── Frame Builder: close ───────────────────────────────────

TEST_CASE("WS builder: close frame encodes status code", "[websocket]") {
    std::string frame = forge::ws::buildCloseFrame(1000);

    REQUIRE(frame.size() == 4);  // 2 header + 2 payload
    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x88);  // FIN + close
    REQUIRE(static_cast<uint8_t>(frame[1]) == 2);
    REQUIRE(static_cast<uint8_t>(frame[2]) == 0x03);
    REQUIRE(static_cast<uint8_t>(frame[3]) == 0xE8);
}

TEST_CASE("WS builder: close frame custom code", "[websocket]") {
    std::string frame = forge::ws::buildCloseFrame(1001);

    REQUIRE(static_cast<uint8_t>(frame[2]) == 0x03);
    REQUIRE(static_cast<uint8_t>(frame[3]) == 0xE9);
}

// ─── Frame Builder: ping/pong ───────────────────────────────

TEST_CASE("WS builder: ping frame with data", "[websocket]") {
    std::string frame = forge::ws::buildPingFrame("abc");

    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x89);  // FIN + ping
    REQUIRE(static_cast<uint8_t>(frame[1]) == 3);
    REQUIRE(frame.substr(2) == "abc");
}

TEST_CASE("WS builder: pong frame empty", "[websocket]") {
    std::string frame = forge::ws::buildPongFrame();

    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x8A);  // FIN + pong
    REQUIRE(static_cast<uint8_t>(frame[1]) == 0);
    REQUIRE(frame.size() == 2);
}

// ─── Frame Builder: length encodings ────────────────────────

TEST_CASE("WS builder: 16-bit length encoding", "[websocket]") {
    std::string payload(200, 'X');
    std::string frame = forge::ws::buildTextFrame(payload);

    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x81);
    REQUIRE(static_cast<uint8_t>(frame[1]) == 126);  // 16-bit length marker
    uint16_t len = static_cast<uint16_t>(
        (static_cast<unsigned>(static_cast<uint8_t>(frame[2])) << 8) |
         static_cast<unsigned>(static_cast<uint8_t>(frame[3])));
    REQUIRE(len == 200);
    REQUIRE(frame.size() == 4 + 200);
}

TEST_CASE("WS builder: 64-bit length encoding", "[websocket]") {
    std::string payload(70000, 'Y');
    std::string frame = forge::ws::buildTextFrame(payload);

    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x81);
    REQUIRE(static_cast<uint8_t>(frame[1]) == 127);  // 64-bit length marker
    REQUIRE(frame.size() == 10 + 70000);
}

// ─── Masking roundtrip ──────────────────────────────────────

TEST_CASE("WS parser: masking roundtrip", "[websocket]") {
    std::string original = "The quick brown fox jumps over the lazy dog";
    uint8_t mask[4] = {0xAB, 0xCD, 0xEF, 0x01};
    std::string frame = buildMaskedFrame(0x1, original, true, mask);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == original);
}

// ─── Fragmentation ──────────────────────────────────────────

TEST_CASE("WS parser: fragmented frames parsed individually", "[websocket]") {
    // Fragment 1: opcode=text, FIN=0
    std::string frag1 = buildMaskedFrame(0x1, "Hel", false);
    // Fragment 2: opcode=continuation(0), FIN=0
    std::string frag2 = buildMaskedFrame(0x0, "lo ", false);
    // Fragment 3: opcode=continuation(0), FIN=1
    std::string frag3 = buildMaskedFrame(0x0, "World", true);

    forge::WebSocketFrameParser parser;

    // Parse fragment 1
    parser.feed(frag1.data(), frag1.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x1);
    REQUIRE_FALSE(parser.fin());
    REQUIRE(parser.payload() == "Hel");
    parser.reset();

    // Parse fragment 2
    parser.feed(frag2.data(), frag2.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x0);
    REQUIRE_FALSE(parser.fin());
    REQUIRE(parser.payload() == "lo ");
    parser.reset();

    // Parse fragment 3
    parser.feed(frag3.data(), frag3.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x0);
    REQUIRE(parser.fin());
    REQUIRE(parser.payload() == "World");
}

TEST_CASE("WS parser: control frame between fragments", "[websocket]") {
    // Fragment 1: text, FIN=0
    std::string frag1 = buildMaskedFrame(0x1, "Part1", false);
    // Ping between fragments
    std::string ping = buildMaskedFrame(0x9, "");
    // Final fragment: continuation, FIN=1
    std::string frag2 = buildMaskedFrame(0x0, "Part2", true);

    // Concatenate all frames
    std::string allData = frag1 + ping + frag2;

    forge::WebSocketFrameParser parser;
    size_t offset = 0;

    // Parse fragment 1
    size_t consumed = parser.feed(allData.data() + offset, allData.size() - offset);
    offset += consumed;
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x1);
    REQUIRE_FALSE(parser.fin());
    parser.reset();

    // Parse ping
    consumed = parser.feed(allData.data() + offset, allData.size() - offset);
    offset += consumed;
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x9);
    parser.reset();

    // Parse final fragment
    consumed = parser.feed(allData.data() + offset, allData.size() - offset);
    offset += consumed;
    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x0);
    REQUIRE(parser.fin());
    REQUIRE(parser.payload() == "Part2");
}

// ─── Zero-length payload ────────────────────────────────────

TEST_CASE("WS parser: zero-length payload", "[websocket]") {
    std::string frame = buildMaskedFrame(0x1, "");

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload().empty());
    REQUIRE(parser.opcode() == 0x1);
}

// ─── Binary frame ───────────────────────────────────────────

TEST_CASE("WS parser: binary frame", "[websocket]") {
    std::string payload = "\x00\x01\x02\xFF\xFE";
    payload.resize(5);  // ensure null doesn't truncate
    std::string frame = buildMaskedFrame(0x2, payload);

    forge::WebSocketFrameParser parser;
    parser.feed(frame.data(), frame.size());

    REQUIRE(parser.isComplete());
    REQUIRE(parser.opcode() == 0x2);
    REQUIRE(parser.payload() == payload);
}

TEST_CASE("WS builder: binary frame", "[websocket]") {
    std::string payload = "\x00\x01\x02";
    payload.resize(3);
    std::string frame = forge::ws::buildBinaryFrame(payload);

    REQUIRE(static_cast<uint8_t>(frame[0]) == 0x82);  // FIN + binary
    REQUIRE(static_cast<uint8_t>(frame[1]) == 3);
    REQUIRE(frame.substr(2) == payload);
}

// ─── Parser reset and reuse ─────────────────────────────────

TEST_CASE("WS parser: reset and parse another frame", "[websocket]") {
    std::string frame1 = buildMaskedFrame(0x1, "First");
    std::string frame2 = buildMaskedFrame(0x1, "Second");

    forge::WebSocketFrameParser parser;

    parser.feed(frame1.data(), frame1.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == "First");

    parser.reset();

    parser.feed(frame2.data(), frame2.size());
    REQUIRE(parser.isComplete());
    REQUIRE(parser.payload() == "Second");
}

// ─── Write buffer overflow ──────────────────────────────────

TEST_CASE("Connection: appendWrite rejects overflow", "[websocket]") {
    forge::Connection conn(-1);  // dummy fd — appendWrite only touches buffer

    // Fill buffer to near capacity
    std::string chunk(1024 * 1024, 'x');  // 1 MB
    for (int i = 0; i < 15; i++) {
        REQUIRE(conn.appendWrite(chunk));  // 15 MB — under 16 MB limit
    }

    // Next 1 MB should still fit (total = 16 MB exactly)
    REQUIRE(conn.appendWrite(chunk));

    // One more byte should fail (would exceed 16 MB)
    CHECK_FALSE(conn.appendWrite("x"));
}

// Policy lock for the per-connection chat:* rate limit applied in
// WebSocketManager::onMessage. Each connection gets its own RateLimiter built
// from these constants; presence/stats frames bypass it entirely (verified by
// inspection of onMessage, which returns for those before this gate). Here we
// pin the bucket behavior the gate relies on: a burst up to MAX is allowed,
// then further chat frames are denied until tokens refill.
TEST_CASE("WS message rate limit: burst allowed then denied", "[websocket]") {
    forge::RateLimiter limiter({forge::constants::WS_RATE_LIMIT_MAX,
                                forge::constants::WS_RATE_LIMIT_REFILL, 60});

    int allowed = 0;
    for (int i = 0; i < forge::constants::WS_RATE_LIMIT_MAX + 5; i++) {
        if (limiter.allow("msg")) allowed++;
    }
    // Exactly MAX tokens in the initial burst (refill is sub-second-negligible
    // within a tight loop), the rest are throttled.
    REQUIRE(allowed == forge::constants::WS_RATE_LIMIT_MAX);

    // A second, independent connection's limiter is unaffected by the first.
    forge::RateLimiter other({forge::constants::WS_RATE_LIMIT_MAX,
                              forge::constants::WS_RATE_LIMIT_REFILL, 60});
    REQUIRE(other.allow("msg"));
}

// ─── App-level heartbeat staleness ───────────────────────────
//
// Live bug: behind `tailscale serve`, a page that navigated away left its
// WebSocket open and something on the path kept answering protocol pings, so
// the connection never went protocol-stale and kept its focused chat channel,
// suppressing chat notifications. These tests drive a real WebSocketManager
// through handleUpgrade/onData, with a closer that mirrors Server::handleClose
// (removeConnection, then drop the Connection).

namespace {

constexpr uint8_t kOpText = 0x1;
constexpr uint8_t kOpPong = 0xA;

struct WsHarness {
    forge::Config config = forge::test::makeAuthTestConfig("ws_heartbeat_test_secret");
    forge::Database db{config};
    forge::AuthService auth{db, config};
    std::unordered_map<int, std::unique_ptr<forge::Connection>> conns;
    std::vector<int> closed;
    forge::WebSocketManager mgr{
        [this](int fd) -> forge::Connection* {
            auto it = conns.find(fd);
            return it == conns.end() ? nullptr : it->second.get();
        },
        [](int) {},
        [this](int fd) { closeConn(fd); },
        auth};

    WsHarness() {
        forge::test::ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
    }
    ~WsHarness() { forge::Logger::setLevel(forge::Logger::Level::DEBUG); }

    // Same order as Server::handleClose: WS bookkeeping first, then the connection.
    void closeConn(int fd) {
        auto it = conns.find(fd);
        if (it == conns.end()) return;
        if (it->second->state == forge::ConnectionState::WebSocket) mgr.removeConnection(fd);
        conns.erase(it);
        closed.push_back(fd);
    }

    int open(int userId) {
        int sv[2];
        REQUIRE(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
        ::close(sv[1]);
        auto conn = std::make_unique<forge::Connection>(sv[0]);
        forge::HttpRequest req;
        req.method = "GET";
        req.path = "/ws";
        req.headers["upgrade"] = "websocket";
        req.headers["connection"] = "Upgrade";
        req.headers["sec-websocket-version"] = "13";
        req.headers["sec-websocket-key"] = "dGhlIHNhbXBsZSBub25jZQ==";
        req.headers["sec-websocket-protocol"] =
            std::string("forge.v1, forge.auth.") + auth.createAccessToken(userId, "member");
        forge::RequestContext ctx(req, *conn);
        int fd = conn->fdRaw();
        conns[fd] = std::move(conn);
        mgr.handleUpgrade(ctx);
        REQUIRE(conns[fd]->state == forge::ConnectionState::WebSocket);
        return fd;
    }

    void send(int fd, uint8_t opcode, const std::string& payload) {
        std::string frame = buildMaskedFrame(opcode, payload);
        mgr.onData(*conns.at(fd), frame.data(), frame.size());
    }

    // Pretend the last app message was `ago` in the past.
    void ageAppHeartbeat(int fd, std::chrono::seconds ago) {
        conns.at(fd)->wsState->lastAppHeartbeat = std::chrono::steady_clock::now() - ago;
    }

    bool contains(const std::vector<int>& v, int fd) {
        return std::find(v.begin(), v.end(), fd) != v.end();
    }
};

}  // namespace

TEST_CASE("WS app heartbeat: answering pings without app heartbeat goes stale",
          "[websocket][ws_heartbeat]") {
    WsHarness h;
    const auto timeout = forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT;
    const auto past = timeout + std::chrono::seconds(30);

    int leftover = h.open(9001);  // page gone, proxy still PONGs
    int live = h.open(9002);      // page alive, SDK heartbeats

    // A freshly upgraded connection counts as heartbeating.
    CHECK(h.mgr.getAppHeartbeatStaleConnections(timeout).empty());

    h.ageAppHeartbeat(leftover, past);
    h.ageAppHeartbeat(live, past);
    h.send(leftover, kOpPong, "");
    h.send(live, kOpPong, "");
    h.send(live, kOpText, R"({"type":"presence:heartbeat"})");

    // Protocol check: both answered pings, neither is protocol-stale.
    CHECK(h.mgr.getStaleConnections(forge::WebSocketManager::STALE_TIMEOUT).empty());

    // App check: only the connection without an app heartbeat is stale.
    auto stale = h.mgr.getAppHeartbeatStaleConnections(timeout);
    REQUIRE(stale.size() == 1);
    CHECK(stale[0] == leftover);
    CHECK_FALSE(h.contains(stale, live));
}

TEST_CASE("WS app heartbeat: any valid client message refreshes it, PONG does not",
          "[websocket][ws_heartbeat]") {
    WsHarness h;
    const auto timeout = forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT;
    const auto past = timeout + std::chrono::seconds(1);
    int fd = h.open(9003);

    h.ageAppHeartbeat(fd, past);
    h.send(fd, kOpPong, "");
    CHECK(h.contains(h.mgr.getAppHeartbeatStaleConnections(timeout), fd));

    // chat:focus is page-generated, so it proves the JS is alive too.
    h.send(fd, kOpText, R"({"type":"chat:focus","channelId":0})");
    CHECK(h.mgr.getAppHeartbeatStaleConnections(timeout).empty());

    // Malformed text does not count.
    h.ageAppHeartbeat(fd, past);
    h.send(fd, kOpText, "not json");
    CHECK(h.contains(h.mgr.getAppHeartbeatStaleConnections(timeout), fd));

    // Just inside the timeout is not stale.
    h.ageAppHeartbeat(fd, timeout - std::chrono::seconds(5));
    CHECK(h.mgr.getAppHeartbeatStaleConnections(timeout).empty());
}

TEST_CASE("WS app heartbeat: closing a stale connection clears channel focus and "
          "un-suppresses chat notifications", "[websocket][ws_heartbeat]") {
    WsHarness h;
    auto& db = h.db;
    auto cleanup = [&] {
        db.executeRaw("DELETE FROM notifications WHERE user_id IN "
                      "(SELECT id FROM users WHERE username LIKE '_wshb_%')");
        db.executeRaw("DELETE FROM chat_channels WHERE created_by IN "
                      "(SELECT id FROM users WHERE username LIKE '_wshb_%')");
        db.executeRaw("DELETE FROM users WHERE username LIKE '_wshb_%'");
    };
    cleanup();

    auto mkUser = [&](const std::string& name) {
        auto row = db.queryOne(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ($1, $2, 'x', 'member') RETURNING id",
            {name, name + "@test.local"});
        return row->getInt("id");
    };
    int sender = mkUser("_wshb_sender");
    int viewer = mkUser("_wshb_viewer");
    int channelId = db.queryOne(
        "INSERT INTO chat_channels (name, type, created_by, is_public) "
        "VALUES ('wshb', 'group', $1, true) RETURNING id",
        {std::to_string(sender)})->getInt("id");
    for (int uid : {sender, viewer}) {
        db.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                   {std::to_string(channelId), std::to_string(uid)});
    }

    forge::NotificationService ns(db);
    ns.setIsUserViewingChannel([&h](int uid, int ch) {
        return h.mgr.isUserViewingChannel(uid, ch);
    });
    auto viewerNotifs = [&] {
        return db.queryOne("SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1 "
                           "AND type = 'chat_message'",
                           {std::to_string(viewer)})->getInt("c");
    };

    int fd = h.open(viewer);
    h.send(fd, kOpText, R"({"type":"chat:focus","channelId":)" + std::to_string(channelId) + "}");
    REQUIRE(h.mgr.isUserViewingChannel(viewer, channelId));

    // While "viewing", a message does not notify.
    ns.notifyChannelMessage(channelId, sender, "sender", "wshb", "first");
    CHECK(viewerNotifs() == 0);

    // Page navigates away: proxy keeps PONGing, app heartbeat stops.
    h.ageAppHeartbeat(fd, forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT +
                              std::chrono::seconds(10));
    h.send(fd, kOpPong, "");
    for (int staleFd : h.mgr.getAppHeartbeatStaleConnections(
             forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT)) {
        h.closeConn(staleFd);
    }
    REQUIRE(h.closed == std::vector<int>{fd});
    CHECK_FALSE(h.mgr.isUserViewingChannel(viewer, channelId));
    CHECK_FALSE(h.mgr.isUserOnline(viewer));

    ns.notifyChannelMessage(channelId, sender, "sender", "wshb", "second");
    CHECK(viewerNotifs() == 1);

    cleanup();
}

TEST_CASE("WS app heartbeat: focus from a socket without app messages stops counting "
          "before the socket is reaped", "[websocket][ws_heartbeat]") {
    WsHarness h;
    const auto focusTimeout = forge::WebSocketManager::FOCUS_HEARTBEAT_TIMEOUT;
    static_assert(forge::WebSocketManager::FOCUS_HEARTBEAT_TIMEOUT <
                  forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT);
    const int user = 9010, channel = 4242;

    int ghost = h.open(user);  // navigated-away page, proxy still PONGs
    h.send(ghost, kOpText, R"({"type":"chat:focus","channelId":4242})");
    REQUIRE(h.mgr.isUserViewingChannel(user, channel));

    // Within the focus window it still counts.
    h.ageAppHeartbeat(ghost, focusTimeout - std::chrono::seconds(5));
    h.send(ghost, kOpPong, "");
    CHECK(h.mgr.isUserViewingChannel(user, channel));

    // Past it: focus ignored, but the socket is not yet reaped.
    h.ageAppHeartbeat(ghost, focusTimeout + std::chrono::seconds(5));
    h.send(ghost, kOpPong, "");
    CHECK_FALSE(h.mgr.isUserViewingChannel(user, channel));
    CHECK(h.mgr.getAppHeartbeatStaleConnections(
              forge::WebSocketManager::APP_HEARTBEAT_TIMEOUT).empty());
    CHECK(h.mgr.isUserOnline(user));

    // A live tab of the same user focused on the channel still counts.
    int live = h.open(user);
    h.send(live, kOpText, R"({"type":"chat:focus","channelId":4242})");
    CHECK(h.mgr.isUserViewingChannel(user, channel));

    // The ghost's heartbeat resuming restores its focus.
    h.closeConn(live);
    CHECK_FALSE(h.mgr.isUserViewingChannel(user, channel));
    h.send(ghost, kOpText, R"({"type":"presence:heartbeat"})");
    CHECK(h.mgr.isUserViewingChannel(user, channel));
}

// ─── Public-Forge N2/N3: token out of the URL, Origin check ──────────────────

namespace {

struct Upgrade {
    int status = 0;            // 0 = switched (101 written), else the HTTP error
    std::string written;       // bytes queued for the client
    bool upgraded = false;
};

Upgrade tryUpgrade(WsHarness& h, const std::map<std::string, std::string>& headers,
                   const std::string& queryToken = "") {
    int sv[2];
    REQUIRE(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    ::close(sv[1]);
    auto conn = std::make_unique<forge::Connection>(sv[0]);
    forge::HttpRequest req;
    req.method = "GET";
    req.path = "/ws";
    req.headers["upgrade"] = "websocket";
    req.headers["connection"] = "Upgrade";
    req.headers["sec-websocket-version"] = "13";
    req.headers["sec-websocket-key"] = "dGhlIHNhbXBsZSBub25jZQ==";
    for (const auto& [k, v] : headers) req.headers[k] = v;
    if (!queryToken.empty()) req.queryParams["token"] = queryToken;
    forge::RequestContext ctx(req, *conn);
    int fd = conn->fdRaw();
    h.conns[fd] = std::move(conn);
    h.mgr.handleUpgrade(ctx);
    Upgrade u;
    u.upgraded = h.conns[fd]->state == forge::ConnectionState::WebSocket;
    u.status = u.upgraded ? 0 : ctx.responseStatus;
    const auto& wb = h.conns[fd]->writeBuffer;
    u.written.assign(wb.begin(), wb.end());
    h.closeConn(fd);
    return u;
}

}  // namespace

TEST_CASE("N2 WS: token in Sec-WebSocket-Protocol, answered with forge.v1 only",
          "[websocket][ws_auth]") {
    WsHarness h;
    const std::string tok = h.auth.createAccessToken(7101, "member");
    auto u = tryUpgrade(h, {{"sec-websocket-protocol", "forge.v1, forge.auth." + tok}});
    REQUIRE(u.upgraded);
    CHECK(u.written.find("HTTP/1.1 101") == 0);
    CHECK(u.written.find("Sec-WebSocket-Protocol: forge.v1\r\n") != std::string::npos);
    CHECK(u.written.find(tok) == std::string::npos);  // the token is never echoed

    // Order does not matter.
    CHECK(tryUpgrade(h, {{"sec-websocket-protocol", "forge.auth." + tok + ",forge.v1"}}).upgraded);

    // A token protocol without forge.v1 cannot be answered: 400.
    CHECK(tryUpgrade(h, {{"sec-websocket-protocol", "forge.auth." + tok}}).status == 400);
    // A bad token: 401. No token at all: 401.
    CHECK(tryUpgrade(h, {{"sec-websocket-protocol", "forge.v1, forge.auth.junk"}}).status == 401);
    CHECK(tryUpgrade(h, {{"sec-websocket-protocol", "forge.v1"}}).status == 401);
    CHECK(tryUpgrade(h, {}).status == 401);
}

TEST_CASE("N2 WS: ?token= works for old phone builds until ws_query_token=false",
          "[websocket][ws_auth]") {
    WsHarness h;
    const std::string tok = h.auth.createAccessToken(7102, "member");
    auto old = tryUpgrade(h, {}, tok);
    REQUIRE(old.upgraded);
    CHECK(old.written.find("Sec-WebSocket-Protocol") == std::string::npos);

    h.mgr.setAllowQueryToken(false);
    CHECK(tryUpgrade(h, {}, tok).status == 401);
    CHECK(tryUpgrade(h, {{"sec-websocket-protocol", "forge.v1, forge.auth." + tok}}).upgraded);
}

TEST_CASE("N3 WS: Origin must be listed or the server's own host", "[websocket][ws_auth]") {
    WsHarness h;
    h.mgr.setAllowedOrigins({"https://forge.example.com", "https://box.tail1234.ts.net"});
    const std::string proto = "forge.v1, forge.auth." + h.auth.createAccessToken(7103, "member");

    auto open = [&](const std::string& origin, const std::string& host,
                    const std::string& fwdHost = "") {
        std::map<std::string, std::string> hd{{"sec-websocket-protocol", proto}, {"host", host}};
        if (!origin.empty()) hd["origin"] = origin;
        if (!fwdHost.empty()) hd["x-forwarded-host"] = fwdHost;
        return tryUpgrade(h, hd);
    };
    CHECK(open("https://forge.example.com", "127.0.0.1:8080").upgraded);       // listed
    CHECK(open("https://box.tail1234.ts.net", "box.tail1234.ts.net").upgraded);
    CHECK(open("", "anything").upgraded);                                      // not a browser
    CHECK(open("http://192.168.1.5:8080", "192.168.1.5:8080").upgraded);       // phone on the LAN
    CHECK(open("https://Forge.Other.net", "forge.other.net:443").upgraded);    // default port
    CHECK(open("https://new.example.org", "127.0.0.1:8080", "new.example.org").upgraded);

    CHECK(open("https://evil.example", "forge.example.com").status == 403);
    CHECK(open("null", "forge.example.com").status == 403);
    CHECK(open("https://forge.example.com.evil.example", "127.0.0.1:8080").status == 403);
    CHECK(open("http://forge.other.net", "forge.other.net:8443").status == 403);
    // The check runs before the token: a foreign page learns nothing about it.
    CHECK(tryUpgrade(h, {{"origin", "https://evil.example"}}).status == 403);

    using M = forge::WebSocketManager;
    CHECK(M::originAllowed("https://a.example", "a.example", "", {}));
    CHECK(M::originAllowed("https://a.example", "x", "a.example, proxy.internal", {}));
    CHECK_FALSE(M::originAllowed("https://a.example/path", "a.example", "", {}));
    CHECK_FALSE(M::originAllowed("chrome-extension://abc", "abc", "", {}));
}

// ─── Audit A-17: a socket ends with its token; stats are admin-only ──────────

TEST_CASE("A-17 WS: a socket is asked to close when its token expires", "[websocket][ws_auth]") {
    WsHarness h;
    int fd = h.open(7201);
    const int64_t exp = h.conns.at(fd)->wsState->tokenExpiresAt;
    REQUIRE(exp > 0);
    using M = forge::WebSocketManager;

    // Before expiry + grace: nothing.
    CHECK(h.mgr.expireAuth(exp + M::AUTH_GRACE_SECONDS - 1).empty());
    CHECK_FALSE(h.conns.at(fd)->wsState->closeSent);

    // Past it: a 4001 close frame is queued, the socket isn't dropped yet.
    h.conns.at(fd)->writeBuffer.clear();
    CHECK(h.mgr.expireAuth(exp + M::AUTH_GRACE_SECONDS).empty());
    REQUIRE(h.conns.at(fd)->wsState->closeSent);
    const auto& wb = h.conns.at(fd)->writeBuffer;
    std::string frame(wb.begin(), wb.end());
    REQUIRE(frame.size() >= 4);
    CHECK(static_cast<uint8_t>(frame[0]) == 0x88);  // FIN + close
    CHECK(((static_cast<uint8_t>(frame[2]) << 8) | static_cast<uint8_t>(frame[3])) == 4001);

    // Asked once only; dropped if the client never answers.
    CHECK(h.mgr.expireAuth(exp + M::AUTH_GRACE_SECONDS + 1).empty());
    auto drop = h.mgr.expireAuth(exp + M::AUTH_GRACE_SECONDS + M::AUTH_CLOSE_WAIT_SECONDS);
    REQUIRE(drop.size() == 1);
    CHECK(drop[0] == fd);
}

TEST_CASE("WS stats:subscribe is refused for members", "[websocket][ws_auth]") {
    WsHarness h;
    int fd = h.open(7202);  // opened as a member
    h.conns.at(fd)->writeBuffer.clear();
    h.send(fd, kOpText, R"({"type":"stats:subscribe"})");
    const auto& wb = h.conns.at(fd)->writeBuffer;
    std::string out(wb.begin(), wb.end());
    CHECK(out.find("FORBIDDEN") != std::string::npos);
    CHECK(out.find("stats:update") == std::string::npos);
}

// ─── Fix round 4 (T1): sign out everywhere ends open sockets ─────────────────

namespace {
int closeCodeQueued(const forge::Connection& c) {
    std::string f(c.writeBuffer.begin(), c.writeBuffer.end());
    for (size_t i = 0; i + 3 < f.size();) {
        const uint8_t op = static_cast<uint8_t>(f[i]) & 0x0F;
        size_t len = static_cast<uint8_t>(f[i + 1]) & 0x7F, hdr = 2;
        if (len == 126) { len = static_cast<size_t>((static_cast<uint8_t>(f[i + 2]) << 8) | static_cast<uint8_t>(f[i + 3])); hdr = 4; }
        if (op == 0x8) return (static_cast<uint8_t>(f[i + hdr]) << 8) | static_cast<uint8_t>(f[i + hdr + 1]);
        i += hdr + len;
    }
    return -1;
}
}  // namespace

TEST_CASE("WS sign-out: closeUserConnections asks that user's sockets to close (T1)",
          "[websocket][ws_auth]") {
    WsHarness h;
    int a1 = h.open(7301), a2 = h.open(7301), b = h.open(7302);
    for (int fd : {a1, a2, b}) h.conns.at(fd)->writeBuffer.clear();
    using M = forge::WebSocketManager;
    const int64_t now = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();

    CHECK(h.mgr.closeUserConnections(7301, now) == 2);
    CHECK(closeCodeQueued(*h.conns.at(a1)) == M::CLOSE_AUTH_EXPIRED);
    CHECK(closeCodeQueued(*h.conns.at(a2)) == M::CLOSE_AUTH_EXPIRED);
    CHECK(closeCodeQueued(*h.conns.at(b)) == -1);
    CHECK(h.mgr.closeUserConnections(7301, now) == 0);  // asked once

    // A client that never answers is dropped after the usual close wait.
    CHECK(h.mgr.expireAuth(now).empty());
    auto drop = h.mgr.expireAuth(now + M::AUTH_CLOSE_WAIT_SECONDS);
    std::sort(drop.begin(), drop.end());
    std::vector<int> want{a1, a2};
    std::sort(want.begin(), want.end());
    CHECK(drop == want);

    // 0 = every user.
    CHECK(h.mgr.closeUserConnections(0, now) == 1);
    CHECK(closeCodeQueued(*h.conns.at(b)) == M::CLOSE_AUTH_EXPIRED);
}
