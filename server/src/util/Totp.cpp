#include "Totp.h"
#include "Crypto.h"
#include "StringUtil.h"

#include <cctype>

namespace forge::Totp {

namespace {
constexpr size_t kSha1Block = 64;
constexpr const char* kBase32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
} // namespace

std::string hmacSha1(const std::string& key, const std::string& message) {
    std::string k = key.size() > kSha1Block ? Crypto::sha1Raw(key) : key;
    k.resize(kSha1Block, '\0');
    std::string inner(kSha1Block, '\0');
    std::string outer(kSha1Block, '\0');
    for (size_t i = 0; i < kSha1Block; ++i) {
        inner[i] = static_cast<char>(k[i] ^ 0x36);
        outer[i] = static_cast<char>(k[i] ^ 0x5c);
    }
    return Crypto::sha1Raw(outer + Crypto::sha1Raw(inner + message));
}

std::string base32Encode(const std::string& bytes) {
    std::string out;
    uint32_t buffer = 0;
    int bits = 0;
    for (char ch : bytes) {
        buffer = (buffer << 8) | static_cast<unsigned char>(ch);
        bits += 8;
        while (bits >= 5) {
            out += kBase32Alphabet[(buffer >> (bits - 5)) & 0x1f];
            bits -= 5;
        }
    }
    if (bits > 0) out += kBase32Alphabet[(buffer << (5 - bits)) & 0x1f];
    return out;
}

std::optional<std::string> base32Decode(const std::string& text) {
    std::string out;
    uint32_t buffer = 0;
    int bits = 0;
    for (char raw : text) {
        if (raw == ' ' || raw == '=' || raw == '-') continue;
        char c = static_cast<char>(std::toupper(static_cast<unsigned char>(raw)));
        int value;
        if (c >= 'A' && c <= 'Z') value = c - 'A';
        else if (c >= '2' && c <= '7') value = c - '2' + 26;
        else return std::nullopt;
        buffer = (buffer << 5) | static_cast<uint32_t>(value);
        bits += 5;
        if (bits >= 8) {
            out += static_cast<char>((buffer >> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return out;
}

std::string codeAt(const std::string& secret, int64_t step) {
    std::string counter(8, '\0');
    uint64_t s = static_cast<uint64_t>(step);
    for (int i = 7; i >= 0; --i) {
        counter[static_cast<size_t>(i)] = static_cast<char>(s & 0xff);
        s >>= 8;
    }
    std::string mac = hmacSha1(secret, counter);
    size_t offset = static_cast<unsigned char>(mac[19]) & 0x0f;
    uint32_t binary = (static_cast<uint32_t>(static_cast<unsigned char>(mac[offset]) & 0x7f) << 24) |
                      (static_cast<uint32_t>(static_cast<unsigned char>(mac[offset + 1])) << 16) |
                      (static_cast<uint32_t>(static_cast<unsigned char>(mac[offset + 2])) << 8) |
                      static_cast<uint32_t>(static_cast<unsigned char>(mac[offset + 3]));
    uint32_t mod = 1;
    for (int i = 0; i < kDigits; ++i) mod *= 10;
    std::string code = std::to_string(binary % mod);
    return std::string(static_cast<size_t>(kDigits) - code.size(), '0') + code;
}

std::optional<int64_t> matchStep(const std::string& secret, const std::string& code,
                                 int64_t unixSeconds, int window) {
    if (code.size() != static_cast<size_t>(kDigits)) return std::nullopt;
    for (char c : code) {
        if (c < '0' || c > '9') return std::nullopt;
    }
    const int64_t now = stepFor(unixSeconds);
    std::optional<int64_t> match;
    // Check every step in the window (no early exit) so timing doesn't say which matched.
    for (int64_t step = now - window; step <= now + window; ++step) {
        if (Crypto::constantTimeEqual(codeAt(secret, step), code) && !match) match = step;
    }
    return match;
}

std::string otpauthUri(const std::string& issuer, const std::string& account,
                       const std::string& base32Secret) {
    const std::string label = StringUtil::urlEncode(issuer) + ":" + StringUtil::urlEncode(account);
    return "otpauth://totp/" + label + "?secret=" + base32Secret +
           "&issuer=" + StringUtil::urlEncode(issuer) + "&algorithm=SHA1&digits=" +
           std::to_string(kDigits) + "&period=" + std::to_string(kStepSeconds);
}

} // namespace forge::Totp
