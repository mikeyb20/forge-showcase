#include "Crypto.h"
#include "Constants.h"

#include <sodium.h>

#include <cstring>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace forge {

namespace {

std::string hashToHex(const unsigned char hash[crypto_hash_sha256_BYTES]) {
    char hex[crypto_hash_sha256_BYTES * 2 + 1];
    sodium_bin2hex(hex, sizeof(hex), hash, crypto_hash_sha256_BYTES);
    return std::string(hex);
}

} // anonymous namespace

void Crypto::init() {
    if (sodium_init() < 0) {
        throw std::runtime_error("libsodium initialization failed");
    }
}

// Argon2id at OWASP's minimum (Password Storage Cheat Sheet: m=19 MiB, t=2, p=1).
// libsodium's MODERATE (256 MiB, t=3) took a large share of a second per hash on the
// single event-loop thread, stalling every other client during each login.
// Each stored hash carries its own parameters, so older MODERATE hashes still verify;
// login re-hashes them with these settings (needsRehash).
namespace {
constexpr unsigned long long kPwOpsLimit = 2;
constexpr size_t kPwMemLimit = 19u * 1024u * 1024u;
} // namespace

std::string Crypto::hashPassword(const std::string& password) {
    char hash[crypto_pwhash_STRBYTES];
    if (crypto_pwhash_str_alg(hash, password.c_str(), password.size(),
                              kPwOpsLimit, kPwMemLimit,
                              crypto_pwhash_ALG_ARGON2ID13) != 0) {
        throw std::runtime_error("Password hashing failed (out of memory?)");
    }
    return std::string(hash);
}

bool Crypto::verifyPassword(const std::string& password, const std::string& hash) {
    return crypto_pwhash_str_verify(hash.c_str(), password.c_str(), password.size()) == 0;
}

bool Crypto::passwordNeedsRehash(const std::string& hash) {
    // 1 = different parameters, -1 = not an Argon2id string libsodium understands.
    return crypto_pwhash_str_needs_rehash(hash.c_str(), kPwOpsLimit, kPwMemLimit) != 0;
}

std::string Crypto::hmacSha256(const std::string& message, const std::string& key) {
    unsigned char out[crypto_auth_hmacsha256_BYTES];
    crypto_auth_hmacsha256_state state;
    crypto_auth_hmacsha256_init(&state,
                                reinterpret_cast<const unsigned char*>(key.data()),
                                key.size());
    crypto_auth_hmacsha256_update(&state,
                                  reinterpret_cast<const unsigned char*>(message.data()),
                                  message.size());
    crypto_auth_hmacsha256_final(&state, out);
    return std::string(reinterpret_cast<const char*>(out), crypto_auth_hmacsha256_BYTES);
}

std::string Crypto::sha256Hex(const std::string& input) {
    unsigned char hash[crypto_hash_sha256_BYTES];
    crypto_hash_sha256(hash,
                       reinterpret_cast<const unsigned char*>(input.data()),
                       input.size());
    return hashToHex(hash);
}

std::string Crypto::sha256HexFile(const std::string& filepath) {
    std::ifstream file(filepath, std::ios::binary);
    if (!file) {
        throw std::runtime_error("Failed to open file for hashing: " + filepath);
    }

    crypto_hash_sha256_state state;
    crypto_hash_sha256_init(&state);

    std::vector<unsigned char> buf(constants::FILE_CHUNK_SIZE);

    while (file) {
        file.read(reinterpret_cast<char*>(buf.data()),
                  static_cast<std::streamsize>(constants::FILE_CHUNK_SIZE));
        auto bytesRead = static_cast<size_t>(file.gcount());
        if (bytesRead > 0) {
            crypto_hash_sha256_update(&state, buf.data(), bytesRead);
        }
    }

    if (file.bad()) {
        throw std::runtime_error("I/O error while hashing file: " + filepath);
    }

    unsigned char hash[crypto_hash_sha256_BYTES];
    crypto_hash_sha256_final(&state, hash);

    return hashToHex(hash);
}

// ─── Standalone SHA-1 (RFC 3174) ────────────────────────────────
// Used only as a protocol marker for WebSocket handshake (RFC 6455).
// NOT used for any security purpose. Public domain implementation.

namespace {

inline uint32_t sha1LeftRotate(uint32_t value, unsigned int count) {
    return (value << count) | (value >> (32 - count));
}

void sha1Compute(const uint8_t* message, size_t len, uint8_t digest[20]) {
    uint32_t h0 = 0x67452301;
    uint32_t h1 = 0xEFCDAB89;
    uint32_t h2 = 0x98BADCFE;
    uint32_t h3 = 0x10325476;
    uint32_t h4 = 0xC3D2E1F0;

    // Pre-processing: padding
    uint64_t bitLen = static_cast<uint64_t>(len) * 8;
    // msg + 1 byte (0x80) + padding + 8 bytes (length)
    size_t paddedLen = len + 1;
    while (paddedLen % 64 != 56) paddedLen++;
    paddedLen += 8;

    std::vector<uint8_t> padded(paddedLen, 0);
    std::memcpy(padded.data(), message, len);
    padded[len] = 0x80;

    // Append bit length in big-endian
    for (unsigned i = 0; i < 8; i++) {
        padded[paddedLen - 1 - static_cast<size_t>(i)] =
            static_cast<uint8_t>(bitLen >> (i * 8));
    }

    // Process each 512-bit (64-byte) block
    for (size_t offset = 0; offset < paddedLen; offset += 64) {
        uint32_t w[80];
        for (unsigned i = 0; i < 16; i++) {
            size_t base = offset + static_cast<size_t>(i) * 4;
            w[i] = (static_cast<uint32_t>(padded[base]) << 24) |
                   (static_cast<uint32_t>(padded[base + 1]) << 16) |
                   (static_cast<uint32_t>(padded[base + 2]) << 8) |
                   static_cast<uint32_t>(padded[base + 3]);
        }
        for (unsigned i = 16; i < 80; i++) {
            w[i] = sha1LeftRotate(w[i-3] ^ w[i-8] ^ w[i-14] ^ w[i-16], 1);
        }

        uint32_t a = h0, b = h1, c = h2, d = h3, e = h4;

        for (unsigned i = 0; i < 80; i++) {
            uint32_t f, k;
            if (i < 20) {
                f = (b & c) | ((~b) & d);
                k = 0x5A827999;
            } else if (i < 40) {
                f = b ^ c ^ d;
                k = 0x6ED9EBA1;
            } else if (i < 60) {
                f = (b & c) | (b & d) | (c & d);
                k = 0x8F1BBCDC;
            } else {
                f = b ^ c ^ d;
                k = 0xCA62C1D6;
            }

            uint32_t temp = sha1LeftRotate(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = sha1LeftRotate(b, 30);
            b = a;
            a = temp;
        }

        h0 += a; h1 += b; h2 += c; h3 += d; h4 += e;
    }

    // Produce the 20-byte digest (big-endian)
    auto store32be = [](uint8_t* dst, uint32_t val) {
        dst[0] = static_cast<uint8_t>(val >> 24);
        dst[1] = static_cast<uint8_t>(val >> 16);
        dst[2] = static_cast<uint8_t>(val >> 8);
        dst[3] = static_cast<uint8_t>(val);
    };
    store32be(digest, h0);
    store32be(digest + 4, h1);
    store32be(digest + 8, h2);
    store32be(digest + 12, h3);
    store32be(digest + 16, h4);
}

} // anonymous namespace

std::string Crypto::sha1Raw(const std::string& input) {
    uint8_t digest[20];
    sha1Compute(reinterpret_cast<const uint8_t*>(input.data()), input.size(), digest);
    return std::string(reinterpret_cast<const char*>(digest), 20);
}

std::string Crypto::base64Encode(const std::string& input) {
    size_t maxLen = sodium_base64_ENCODED_LEN(input.size(), sodium_base64_VARIANT_ORIGINAL);
    std::string encoded(maxLen, '\0');
    sodium_bin2base64(encoded.data(), maxLen,
                      reinterpret_cast<const unsigned char*>(input.data()),
                      input.size(),
                      sodium_base64_VARIANT_ORIGINAL);
    size_t len = std::strlen(encoded.c_str());
    encoded.resize(len);
    return encoded;
}

std::string Crypto::base64urlEncode(const std::string& input) {
    // Use sodium base64 with no padding variant, then swap +/ to -_
    size_t maxLen = sodium_base64_ENCODED_LEN(input.size(), sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    std::string encoded(maxLen, '\0');
    sodium_bin2base64(encoded.data(), maxLen,
                      reinterpret_cast<const unsigned char*>(input.data()),
                      input.size(),
                      sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    // sodium_bin2base64 null-terminates; trim to actual length
    size_t len = std::strlen(encoded.c_str());
    encoded.resize(len);
    return encoded;
}

std::string Crypto::base64urlDecode(const std::string& input) {
    size_t binLen = 0;
    // Allocate enough space: input.size() * 3/4 + some slack
    std::string decoded(input.size(), '\0');
    if (sodium_base642bin(reinterpret_cast<unsigned char*>(decoded.data()),
                          decoded.size(),
                          input.c_str(), input.size(),
                          "= \n\r", &binLen, nullptr,
                          sodium_base64_VARIANT_URLSAFE_NO_PADDING) != 0) {
        throw std::runtime_error("base64url decode failed");
    }
    decoded.resize(binLen);
    return decoded;
}

std::string Crypto::randomHex(size_t numBytes) {
    std::vector<unsigned char> buf(numBytes);
    randombytes_buf(buf.data(), numBytes);
    std::vector<char> hex(numBytes * 2 + 1);
    sodium_bin2hex(hex.data(), hex.size(), buf.data(), numBytes);
    return std::string(hex.data());
}

std::string Crypto::randomBytes(size_t numBytes) {
    std::string buf(numBytes, '\0');
    randombytes_buf(buf.data(), numBytes);
    return buf;
}

std::string Crypto::generateRequestId() {
    return randomHex(16);
}

bool Crypto::constantTimeEqual(const std::string& a, const std::string& b) {
    if (a.size() != b.size()) return false;
    return sodium_memcmp(a.data(), b.data(), a.size()) == 0;
}

} // namespace forge
