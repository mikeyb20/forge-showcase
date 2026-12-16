#pragma once

#include <cstdint>
#include <optional>
#include <string>

namespace forge {

// Time-based one-time passwords (RFC 6238, the "authenticator app" codes):
// HMAC-SHA1, 6 digits, 30-second steps. SHA-1 because Google Authenticator and
// most apps ignore any other algorithm in the otpauth:// URI.
namespace Totp {

inline constexpr int kDigits = 6;
inline constexpr int kStepSeconds = 30;
inline constexpr size_t kSecretBytes = 20;  // 160 bits, as RFC 4226 recommends

// HMAC-SHA1 (RFC 2104) on Crypto::sha1Raw; returns the raw 20-byte digest.
std::string hmacSha1(const std::string& key, const std::string& message);

// RFC 4648 base32, upper case, no padding (what authenticator apps expect).
std::string base32Encode(const std::string& bytes);
// Accepts lower case, spaces and '=' padding; nullopt on any other character.
std::optional<std::string> base32Decode(const std::string& text);

// The code for one time step (HOTP, RFC 4226), zero-padded to kDigits.
std::string codeAt(const std::string& secret, int64_t step);

// Step number for a Unix time.
inline int64_t stepFor(int64_t unixSeconds) { return unixSeconds / kStepSeconds; }

// The step `code` matches within +/- window steps of `unixSeconds`, or nullopt.
// Constant-time compare per step; codes that aren't kDigits digits never match.
std::optional<int64_t> matchStep(const std::string& secret, const std::string& code,
                                 int64_t unixSeconds, int window = 1);

// otpauth://totp/<issuer>:<account>?secret=...&issuer=...&algorithm=SHA1&digits=6&period=30
std::string otpauthUri(const std::string& issuer, const std::string& account,
                       const std::string& base32Secret);

} // namespace Totp
} // namespace forge
