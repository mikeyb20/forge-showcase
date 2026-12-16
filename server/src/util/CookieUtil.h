#pragma once

#include <string>

namespace forge {

struct CookieUtil {
    // True when the request reached us over HTTPS. Behind an HTTPS-terminating
    // proxy the socket is plain HTTP, so trust the proxy's X-Forwarded-Proto.
    // Direct plain-HTTP (dev/LAN) -> false. Decides the cookies' Secure flag.
    // Pass the request's x-forwarded-proto header value.
    static bool isSecureProto(const std::string& forwardedProto);

    // `secure` adds the `Secure` attribute (set it when the request reached us
    // over HTTPS, e.g. X-Forwarded-Proto: https). A `Secure` cookie is rejected
    // by browsers over plain HTTP, so it must be conditional behind a proxy.
    static std::string buildRefreshCookie(const std::string& token, int maxAgeSecs, bool secure);
    static std::string clearRefreshCookie(bool secure);

    // Games pass (fix list 80): sent only to /games/*, never readable by scripts.
    static constexpr const char* kGamePassCookie = "forge_game_pass";
    static std::string buildGamePassCookie(const std::string& token, int maxAgeSecs, bool secure);

    static std::string extractCookie(const std::string& cookieHeader, const std::string& name);
};

} // namespace forge
