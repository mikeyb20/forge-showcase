#pragma once

#include <string>

namespace forge {

class Crypto {
public:
    static void init();

    // Password hashing (Argon2id via libsodium)
    static std::string hashPassword(const std::string& password);
    static bool verifyPassword(const std::string& password, const std::string& hash);
    // True when a stored hash was made with other parameters than hashPassword uses now.
    static bool passwordNeedsRehash(const std::string& hash);

    // HMAC-SHA256: returns raw 32-byte string
    static std::string hmacSha256(const std::string& message, const std::string& key);

    // SHA-256: returns 64-char hex string
    static std::string sha256Hex(const std::string& input);

    // SHA-256 of a file on disk, read in 64KB chunks (never loads full file)
    static std::string sha256HexFile(const std::string& filepath);

    // Base64url (no padding, URL-safe alphabet)
    static std::string base64urlEncode(const std::string& input);
    static std::string base64urlDecode(const std::string& input);

    // SHA-1: returns raw 20-byte digest (for WebSocket handshake per RFC 6455)
    static std::string sha1Raw(const std::string& input);

    // Standard base64 encode (with padding, +/ alphabet)
    static std::string base64Encode(const std::string& input);

    // Random hex string (numBytes random bytes → 2*numBytes hex chars)
    static std::string randomHex(size_t numBytes);

    // numBytes raw random bytes (libsodium randombytes_buf)
    static std::string randomBytes(size_t numBytes);

    // Generate a unique request ID (16 random bytes → 32-char hex)
    static std::string generateRequestId();

    // Constant-time comparison
    static bool constantTimeEqual(const std::string& a, const std::string& b);
};

} // namespace forge
