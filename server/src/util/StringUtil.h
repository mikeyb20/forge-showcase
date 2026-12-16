#pragma once

#include <optional>
#include <string>

namespace forge {

struct StringUtil {
    static std::optional<int> toInt(const std::string& str);
    static std::optional<int64_t> toInt64(const std::string& str);
    static std::string trim(const std::string& str);
    static std::string toLower(const std::string& str);
    static bool isValidEmail(const std::string& email);
    // RFC 3986 percent-encoding for a URL query value: everything except
    // unreserved characters (A-Z a-z 0-9 - . _ ~) becomes %XX.
    static std::string urlEncode(const std::string& str);
    // The first maxBytes bytes of str, shortened further so a multi-byte UTF-8 character
    // is never cut in half (a half character makes JSON dump() throw and Postgres refuse).
    static std::string utf8Prefix(const std::string& str, size_t maxBytes);
    // Well-formed UTF-8 (RFC 3629): no stray or cut bytes, no overlong forms, no UTF-16
    // surrogates, nothing past U+10FFFF. Postgres refuses the rest.
    static bool isValidUtf8(const std::string& str);
    // Byte length of the UTF-8 character that starts with lead byte c (1-4), 0 if c can't
    // start one. Only meaningful on a string isValidUtf8 accepted.
    static size_t utf8CharLength(unsigned char c);
};

} // namespace forge
