#include "CookieUtil.h"
#include "StringUtil.h"

namespace forge {

bool CookieUtil::isSecureProto(const std::string& forwardedProto) {
    return StringUtil::toLower(forwardedProto) == "https";
}

static std::string cookieAttrs(bool secure) {
    return std::string("; HttpOnly") + (secure ? "; Secure" : "") +
           "; SameSite=Strict; Path=/api/v1/auth";
}

std::string CookieUtil::buildRefreshCookie(const std::string& token, int maxAgeSecs, bool secure) {
    return "refresh_token=" + token + cookieAttrs(secure) + "; Max-Age=" +
           std::to_string(maxAgeSecs);
}

std::string CookieUtil::clearRefreshCookie(bool secure) {
    return std::string("refresh_token=") + cookieAttrs(secure) + "; Max-Age=0";
}

std::string CookieUtil::buildGamePassCookie(const std::string& token, int maxAgeSecs,
                                            bool secure) {
    return std::string(kGamePassCookie) + "=" + token + "; HttpOnly" + (secure ? "; Secure" : "") +
           "; SameSite=Strict; Path=/games/; Max-Age=" + std::to_string(maxAgeSecs);
}

std::string CookieUtil::extractCookie(const std::string& cookieHeader, const std::string& name) {
    std::string search = name + "=";
    size_t pos = 0;

    while (pos < cookieHeader.size()) {
        // Skip whitespace
        while (pos < cookieHeader.size() && cookieHeader[pos] == ' ') pos++;

        if (cookieHeader.compare(pos, search.size(), search) == 0) {
            size_t valueStart = pos + search.size();
            size_t valueEnd = cookieHeader.find(';', valueStart);
            if (valueEnd == std::string::npos) valueEnd = cookieHeader.size();
            return cookieHeader.substr(valueStart, valueEnd - valueStart);
        }

        // Skip to next cookie
        pos = cookieHeader.find(';', pos);
        if (pos == std::string::npos) break;
        pos++; // skip ';'
    }

    return "";
}

} // namespace forge
