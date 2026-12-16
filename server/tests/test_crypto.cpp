#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>

#include "util/Crypto.h"
#include "util/StringUtil.h"

#include <sodium.h>
#include "util/Json.h"

#include "test_helpers.h"

// ─── Password Hashing ───────────────────────────────────────

TEST_CASE("Crypto: password hash roundtrip", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string hash = forge::Crypto::hashPassword("MyPassword123");
    REQUIRE_FALSE(hash.empty());
    REQUIRE(forge::Crypto::verifyPassword("MyPassword123", hash));
}

TEST_CASE("Crypto: wrong password rejects", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string hash = forge::Crypto::hashPassword("CorrectPassword");
    REQUIRE_FALSE(forge::Crypto::verifyPassword("WrongPassword", hash));
}

TEST_CASE("Crypto: different salts produce different hashes", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string hash1 = forge::Crypto::hashPassword("SamePassword");
    std::string hash2 = forge::Crypto::hashPassword("SamePassword");
    REQUIRE(hash1 != hash2);
}

// ─── HMAC-SHA256 ────────────────────────────────────────────

TEST_CASE("Crypto: HMAC-SHA256 produces 32 bytes", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string mac = forge::Crypto::hmacSha256("hello", "secret");
    REQUIRE(mac.size() == 32);
}

TEST_CASE("Crypto: HMAC-SHA256 is deterministic", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string mac1 = forge::Crypto::hmacSha256("hello", "secret");
    std::string mac2 = forge::Crypto::hmacSha256("hello", "secret");
    REQUIRE(mac1 == mac2);
}

TEST_CASE("Crypto: HMAC-SHA256 different keys differ", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string mac1 = forge::Crypto::hmacSha256("hello", "key1");
    std::string mac2 = forge::Crypto::hmacSha256("hello", "key2");
    REQUIRE(mac1 != mac2);
}

// ─── SHA-256 Hex ────────────────────────────────────────────

TEST_CASE("Crypto: SHA-256 hex output is 64 chars", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string hex = forge::Crypto::sha256Hex("test input");
    REQUIRE(hex.size() == 64);
    for (char c : hex) {
        REQUIRE(((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')));
    }
}

// ─── SHA-256 File ───────────────────────────────────────────

TEST_CASE("Crypto: sha256HexFile matches sha256Hex for same content", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string content = "Hello, this is test content for streaming SHA-256!";
    std::string expected = forge::Crypto::sha256Hex(content);

    std::string tmpPath = "/tmp/forge_test_sha256file.bin";
    {
        std::ofstream f(tmpPath, std::ios::binary);
        f.write(content.data(), static_cast<std::streamsize>(content.size()));
    }

    std::string fileHash = forge::Crypto::sha256HexFile(tmpPath);
    REQUIRE(fileHash == expected);
    REQUIRE(fileHash.size() == 64);

    std::filesystem::remove(tmpPath);
}

TEST_CASE("Crypto: sha256HexFile throws for missing file", "[crypto]") {
    forge::test::ensureCryptoInit();
    REQUIRE_THROWS_AS(forge::Crypto::sha256HexFile("/tmp/nonexistent_file_12345.bin"),
                      std::runtime_error);
}

// ─── Base64url ──────────────────────────────────────────────

TEST_CASE("Crypto: base64url encode/decode roundtrip", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string original = R"({"alg":"HS256","typ":"JWT"})";
    std::string encoded = forge::Crypto::base64urlEncode(original);
    std::string decoded = forge::Crypto::base64urlDecode(encoded);
    REQUIRE(decoded == original);
}

TEST_CASE("Crypto: base64url no padding chars", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string encoded = forge::Crypto::base64urlEncode("test");
    REQUIRE(encoded.find('=') == std::string::npos);
}

TEST_CASE("Crypto: base64url no +/ chars", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string data = "\xff\xfe\xfd\xfc\xfb\xfa";
    std::string encoded = forge::Crypto::base64urlEncode(data);
    REQUIRE(encoded.find('+') == std::string::npos);
    REQUIRE(encoded.find('/') == std::string::npos);
}

// ─── Random Hex ─────────────────────────────────────────────

TEST_CASE("Crypto: random hex correct length", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string hex16 = forge::Crypto::randomHex(16);
    REQUIRE(hex16.size() == 32);
    std::string hex64 = forge::Crypto::randomHex(64);
    REQUIRE(hex64.size() == 128);
}

TEST_CASE("Crypto: random hex two calls differ", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string a = forge::Crypto::randomHex(32);
    std::string b = forge::Crypto::randomHex(32);
    REQUIRE(a != b);
}

// ─── Constant-Time Equal ────────────────────────────────────

TEST_CASE("Crypto: constant-time equal same strings", "[crypto]") {
    forge::test::ensureCryptoInit();
    REQUIRE(forge::Crypto::constantTimeEqual("hello", "hello"));
}

TEST_CASE("Crypto: constant-time equal different strings", "[crypto]") {
    forge::test::ensureCryptoInit();
    REQUIRE_FALSE(forge::Crypto::constantTimeEqual("hello", "world"));
}

TEST_CASE("Crypto: constant-time equal different lengths", "[crypto]") {
    forge::test::ensureCryptoInit();
    REQUIRE_FALSE(forge::Crypto::constantTimeEqual("short", "longer string"));
}

// ─── JWT Structure Tests ────────────────────────────────────

TEST_CASE("JWT: create and validate structure", "[crypto]") {
    forge::test::ensureCryptoInit();

    std::string header = R"({"alg":"HS256","typ":"JWT"})";
    forge::JsonValue payload;
    payload["sub"] = 42;
    payload["role"] = "admin";
    auto now = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    payload["iat"] = now;
    payload["exp"] = now + 900;

    std::string secret = "test_secret_key_for_jwt_testing";
    std::string encodedHeader = forge::Crypto::base64urlEncode(header);
    std::string encodedPayload = forge::Crypto::base64urlEncode(payload.dump());
    std::string signingInput = encodedHeader + "." + encodedPayload;
    std::string signature = forge::Crypto::hmacSha256(signingInput, secret);
    std::string token = signingInput + "." + forge::Crypto::base64urlEncode(signature);

    REQUIRE(std::count(token.begin(), token.end(), '.') == 2);

    // Decode and verify header
    std::string decodedHeader = forge::Crypto::base64urlDecode(encodedHeader);
    auto headerJson = forge::Json::parse(decodedHeader);
    REQUIRE(headerJson["alg"] == "HS256");
    REQUIRE(headerJson["typ"] == "JWT");
}

TEST_CASE("JWT: structure has three parts", "[crypto]") {
    forge::test::ensureCryptoInit();

    std::string header = R"({"alg":"HS256","typ":"JWT"})";
    forge::JsonValue payload;
    payload["sub"] = 1;
    payload["role"] = "member";
    auto now = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    payload["iat"] = now;
    payload["exp"] = now + 300;

    std::string secret = "test_key";
    std::string eh = forge::Crypto::base64urlEncode(header);
    std::string ep = forge::Crypto::base64urlEncode(payload.dump());
    std::string si = eh + "." + ep;
    std::string sig = forge::Crypto::hmacSha256(si, secret);
    std::string token = si + "." + forge::Crypto::base64urlEncode(sig);

    int dots = 0;
    for (char c : token) { if (c == '.') dots++; }
    REQUIRE(dots == 2);
}

TEST_CASE("Crypto: password hashing uses OWASP minimum, older hashes still verify", "[crypto]") {
    forge::test::ensureCryptoInit();
    std::string h = forge::Crypto::hashPassword("Correct Horse 1!");
    REQUIRE(h.rfind("$argon2id$", 0) == 0);
    REQUIRE(h.find("m=19456,t=2,p=1") != std::string::npos);
    REQUIRE(forge::Crypto::verifyPassword("Correct Horse 1!", h));
    REQUIRE_FALSE(forge::Crypto::passwordNeedsRehash(h));

    // A hash from the old MODERATE settings (256 MiB, t=3) still verifies and is flagged.
    char old[crypto_pwhash_STRBYTES];
    const std::string pw = "Old Password 9!";
    REQUIRE(crypto_pwhash_str(old, pw.c_str(), pw.size(), crypto_pwhash_OPSLIMIT_MODERATE,
                              crypto_pwhash_MEMLIMIT_MODERATE) == 0);
    REQUIRE(forge::Crypto::verifyPassword(pw, old));
    REQUIRE(forge::Crypto::passwordNeedsRehash(old));
    REQUIRE(forge::Crypto::passwordNeedsRehash("not a hash"));
}

TEST_CASE("StringUtil::utf8Prefix never cuts a character in half", "[crypto][unit]") {
    using forge::StringUtil;
    const std::string s = "ab\xE2\x80\x94" "cd";  // "ab—cd", the dash is 3 bytes
    REQUIRE(StringUtil::utf8Prefix(s, 100) == s);
    REQUIRE(StringUtil::utf8Prefix(s, 2) == "ab");
    REQUIRE(StringUtil::utf8Prefix(s, 3) == "ab");
    REQUIRE(StringUtil::utf8Prefix(s, 4) == "ab");
    REQUIRE(StringUtil::utf8Prefix(s, 5) == "ab\xE2\x80\x94");
    REQUIRE(StringUtil::utf8Prefix("", 0).empty());
    // The cut result always dumps as JSON (the assistant history crash).
    REQUIRE_NOTHROW(nlohmann::json(StringUtil::utf8Prefix(s, 4)).dump());
}
