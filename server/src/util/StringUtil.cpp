#include "StringUtil.h"

#include <cctype>
#include <stdexcept>

namespace forge {

std::optional<int> StringUtil::toInt(const std::string& str) {
    if (str.empty()) return std::nullopt;
    try {
        size_t pos = 0;
        int val = std::stoi(str, &pos);
        if (pos != str.size()) return std::nullopt;
        return val;
    } catch (const std::invalid_argument&) {
        return std::nullopt;
    } catch (const std::out_of_range&) {
        return std::nullopt;
    }
}

std::optional<int64_t> StringUtil::toInt64(const std::string& str) {
    if (str.empty()) return std::nullopt;
    try {
        size_t pos = 0;
        int64_t val = std::stoll(str, &pos);
        if (pos != str.size()) return std::nullopt;
        return val;
    } catch (const std::invalid_argument&) {
        return std::nullopt;
    } catch (const std::out_of_range&) {
        return std::nullopt;
    }
}

std::string StringUtil::trim(const std::string& str) {
    auto start = str.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) return "";
    auto end = str.find_last_not_of(" \t\r\n");
    return str.substr(start, end - start + 1);
}

bool StringUtil::isValidEmail(const std::string& email) {
    auto at = email.find('@');
    if (at == std::string::npos || at == 0) return false;
    auto dot = email.find('.', at + 1);
    if (dot == std::string::npos || dot == at + 1) return false;
    if (dot + 1 >= email.size()) return false;
    return true;
}

std::string StringUtil::toLower(const std::string& str) {
    std::string result;
    result.reserve(str.size());
    for (char c : str) {
        result += static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    }
    return result;
}

std::string StringUtil::urlEncode(const std::string& str) {
    static const char hex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(str.size());
    for (char ch : str) {
        const auto c = static_cast<unsigned char>(ch);
        bool unreserved = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                          (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_' || c == '~';
        if (unreserved) {
            out += static_cast<char>(c);
        } else {
            out += '%';
            out += hex[c >> 4];
            out += hex[c & 0x0F];
        }
    }
    return out;
}

std::string StringUtil::utf8Prefix(const std::string& str, size_t maxBytes) {
    if (str.size() <= maxBytes) return str;
    size_t end = maxBytes;
    // Step back over continuation bytes (10xxxxxx) to the start of the cut character,
    // then drop that character: it does not fit.
    while (end > 0 && (static_cast<unsigned char>(str[end]) & 0xC0) == 0x80) --end;
    return str.substr(0, end);
}

size_t StringUtil::utf8CharLength(unsigned char c) {
    if (c < 0x80) return 1;
    if (c >= 0xC2 && c <= 0xDF) return 2;
    if (c >= 0xE0 && c <= 0xEF) return 3;
    if (c >= 0xF0 && c <= 0xF4) return 4;
    return 0;  // continuation byte, C0/C1 (always overlong) or F5..FF
}

bool StringUtil::isValidUtf8(const std::string& str) {
    const size_t n = str.size();
    for (size_t i = 0; i < n;) {
        const auto c = static_cast<unsigned char>(str[i]);
        const size_t len = utf8CharLength(c);
        if (len == 0 || i + len > n) return false;
        for (size_t k = 1; k < len; ++k) {
            if ((static_cast<unsigned char>(str[i + k]) & 0xC0) != 0x80) return false;
        }
        if (len >= 3) {
            const auto c1 = static_cast<unsigned char>(str[i + 1]);
            if (c == 0xE0 && c1 < 0xA0) return false;  // overlong 3-byte
            if (c == 0xED && c1 > 0x9F) return false;  // U+D800..U+DFFF surrogates
            if (c == 0xF0 && c1 < 0x90) return false;  // overlong 4-byte
            if (c == 0xF4 && c1 > 0x8F) return false;  // past U+10FFFF
        }
        i += len;
    }
    return true;
}

} // namespace forge
