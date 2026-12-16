#include "HttpClient.h"
#include "Logger.h"

#include <curl/curl.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>

#include <algorithm>
#include <cstring>

namespace forge {

// Global curl init (thread-safe for multi-threaded use)
static const bool curlInitialized = [] {
    curl_global_init(CURL_GLOBAL_DEFAULT);
    return true;
}();

HttpClient::HttpClient() {
    (void)curlInitialized;
    curl_ = curl_easy_init();
    if (!curl_) {
        Logger::error("general", "Failed to initialize CURL handle", {});
    }
}

HttpClient::~HttpClient() {
    if (curl_) {
        curl_easy_cleanup(static_cast<CURL*>(curl_));
    }
}

void HttpClient::setDefaultHeader(const std::string& name, const std::string& value) {
    defaultHeaders_.emplace_back(name, value);
}

size_t HttpClient::writeCallback(char* ptr, size_t size, size_t nmemb, void* userdata) {
    auto* body = static_cast<std::string*>(userdata);
    size_t totalSize = size * nmemb;
    body->append(ptr, totalSize);
    return totalSize;
}

namespace {

struct CappedBody {
    std::string* body;
    size_t max;
};

size_t cappedWriteCallback(char* ptr, size_t size, size_t nmemb, void* userdata) {
    auto* cb = static_cast<CappedBody*>(userdata);
    size_t total = size * nmemb;
    if (cb->body->size() + total > cb->max) return 0;  // curl aborts with WRITE_ERROR
    cb->body->append(ptr, total);
    return total;
}

bool ipv4IsPublic(uint32_t a) {  // a in host byte order
    auto in = [a](uint32_t net, int bits) {
        uint32_t mask = bits == 0 ? 0 : 0xFFFFFFFFu << (32 - bits);
        return (a & mask) == net;
    };
    return !(in(0x00000000, 8)       // 0.0.0.0/8 "this network"
             || in(0x0A000000, 8)    // 10/8
             || in(0x64400000, 10)   // 100.64/10 CGNAT, Tailscale
             || in(0x7F000000, 8)    // loopback
             || in(0xA9FE0000, 16)   // link-local, cloud metadata
             || in(0xAC100000, 12)   // 172.16/12
             || in(0xC0000000, 24)   // 192.0.0/24 IETF
             || in(0xC0A80000, 16)   // 192.168/16
             || in(0xC6120000, 15)   // 198.18/15 benchmarking
             || in(0xE0000000, 4)    // multicast
             || in(0xF0000000, 4));  // reserved + broadcast
}

curl_socket_t publicOnlyOpenSocket(void*, curlsocktype purpose, struct curl_sockaddr* address) {
    if (purpose != CURLSOCKTYPE_IPCXN || !HttpClient::isPublicAddress(&address->addr)) {
        Logger::warn("general", "Blocked outbound connection to a non-public address", {});
        return CURL_SOCKET_BAD;
    }
    return ::socket(address->family, address->socktype, address->protocol);
}

}  // namespace

bool HttpClient::isPublicAddress(const void* addr) {
    const auto* sa = static_cast<const sockaddr*>(addr);
    if (sa->sa_family == AF_INET) {
        const auto* v4 = static_cast<const sockaddr_in*>(addr);
        return ipv4IsPublic(ntohl(v4->sin_addr.s_addr));
    }
    if (sa->sa_family == AF_INET6) {
        const auto* v6 = static_cast<const sockaddr_in6*>(addr);
        const uint8_t* b = v6->sin6_addr.s6_addr;
        static const uint8_t kMapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF};
        if (std::memcmp(b, kMapped, 12) == 0) {  // ::ffff:a.b.c.d
            uint32_t a = (uint32_t{b[12]} << 24) | (uint32_t{b[13]} << 16) |
                         (uint32_t{b[14]} << 8) | uint32_t{b[15]};
            return ipv4IsPublic(a);
        }
        static const uint8_t kZero[15] = {};
        if (std::memcmp(b, kZero, 15) == 0) return false;  // :: and ::1
        if ((b[0] & 0xFE) == 0xFC) return false;            // fc00::/7 unique local
        if (b[0] == 0xFE && (b[1] & 0xC0) == 0x80) return false;  // fe80::/10 link-local
        if (b[0] == 0xFF) return false;                     // multicast
        if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B) return false;  // NAT64
        return true;
    }
    return false;
}

size_t HttpClient::headerCallback(char* ptr, size_t size, size_t nmemb, void* userdata) {
    auto* headers = static_cast<std::unordered_map<std::string, std::string>*>(userdata);
    size_t totalSize = size * nmemb;
    std::string line(ptr, totalSize);

    // Trim trailing \r\n
    while (!line.empty() && (line.back() == '\r' || line.back() == '\n')) {
        line.pop_back();
    }

    auto colonPos = line.find(':');
    if (colonPos != std::string::npos) {
        std::string name = line.substr(0, colonPos);
        std::string value = line.substr(colonPos + 1);
        // Trim leading whitespace from value
        auto start = value.find_first_not_of(' ');
        if (start != std::string::npos) {
            value = value.substr(start);
        }
        // Lowercase the header name for consistent lookup
        std::transform(name.begin(), name.end(), name.begin(),
                       [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        (*headers)[name] = value;
    }

    return totalSize;
}

HttpClientResponse HttpClient::get(const std::string& url,
                                    const std::vector<std::pair<std::string, std::string>>& headers,
                                    int timeoutSeconds) {
    HttpClientResponse response;
    auto* curl = static_cast<CURL*>(curl_);
    if (!curl) {
        return response;
    }

    curl_easy_reset(curl);

    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_HTTPGET, 1L);
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
    curl_easy_setopt(curl, CURLOPT_MAXREDIRS, 5L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, static_cast<long>(timeoutSeconds));
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 5L);
    curl_easy_setopt(curl, CURLOPT_USERAGENT, "Forge/1.0");

    if (publicOnly_) {
        curl_easy_setopt(curl, CURLOPT_OPENSOCKETFUNCTION, publicOnlyOpenSocket);
#if LIBCURL_VERSION_NUM >= 0x075500  // 7.85: string form; the bitmask is deprecated
        curl_easy_setopt(curl, CURLOPT_PROTOCOLS_STR, "http,https");
        curl_easy_setopt(curl, CURLOPT_REDIR_PROTOCOLS_STR, "http,https");
#else
        curl_easy_setopt(curl, CURLOPT_PROTOCOLS, static_cast<long>(CURLPROTO_HTTP | CURLPROTO_HTTPS));
        curl_easy_setopt(curl, CURLOPT_REDIR_PROTOCOLS,
                         static_cast<long>(CURLPROTO_HTTP | CURLPROTO_HTTPS));
#endif
    }

    // Response body
    CappedBody capped{&response.body, maxBodyBytes_};
    if (maxBodyBytes_ > 0) {
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, cappedWriteCallback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &capped);
    } else {
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, writeCallback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response.body);
    }

    // Response headers
    curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, headerCallback);
    curl_easy_setopt(curl, CURLOPT_HEADERDATA, &response.headers);

    // Build request headers
    struct curl_slist* headerList = nullptr;
    for (const auto& [name, value] : defaultHeaders_) {
        std::string h = name + ": " + value;
        headerList = curl_slist_append(headerList, h.c_str());
    }
    for (const auto& [name, value] : headers) {
        std::string h = name + ": " + value;
        headerList = curl_slist_append(headerList, h.c_str());
    }
    if (headerList) {
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headerList);
    }

    CURLcode res = curl_easy_perform(curl);

    if (headerList) {
        curl_slist_free_all(headerList);
    }

    if (res == CURLE_OK) {
        long httpCode = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &httpCode);
        response.statusCode = static_cast<int>(httpCode);
    } else if (res == CURLE_WRITE_ERROR && maxBodyBytes_ > 0) {
        Logger::debug("general", "HTTP response over the size cap", {{"url", url}});
        response.body.clear();
        response.statusCode = 0;
    } else if (res == CURLE_OPERATION_TIMEDOUT) {
        Logger::debug("general", "HTTP request timed out", {{"url", url}});
        response.statusCode = 0;
    } else if (res == CURLE_COULDNT_CONNECT) {
        Logger::debug("general", "HTTP connection failed", {{"url", url}});
        response.statusCode = 0;
    } else {
        Logger::debug("general", "HTTP request failed",
                      {{"url", url}, {"error", std::string(curl_easy_strerror(res))}});
        response.statusCode = 0;
    }

    return response;
}

HttpClientResponse HttpClient::post(const std::string& url,
                                     const std::string& body,
                                     const std::vector<std::pair<std::string, std::string>>& headers,
                                     int timeoutSeconds) {
    HttpClientResponse response;
    auto* curl = static_cast<CURL*>(curl_);
    if (!curl) {
        return response;
    }

    curl_easy_reset(curl);

    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_POST, 1L);
    curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body.c_str());
    curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(body.size()));
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 0L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, static_cast<long>(timeoutSeconds));
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 5L);
    curl_easy_setopt(curl, CURLOPT_USERAGENT, "Forge/1.0");

    // Response body
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, writeCallback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response.body);

    // Response headers
    curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, headerCallback);
    curl_easy_setopt(curl, CURLOPT_HEADERDATA, &response.headers);

    // Build request headers
    struct curl_slist* headerList = nullptr;
    for (const auto& [name, value] : defaultHeaders_) {
        std::string h = name + ": " + value;
        headerList = curl_slist_append(headerList, h.c_str());
    }
    for (const auto& [name, value] : headers) {
        std::string h = name + ": " + value;
        headerList = curl_slist_append(headerList, h.c_str());
    }
    if (headerList) {
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headerList);
    }

    CURLcode res = curl_easy_perform(curl);

    if (headerList) {
        curl_slist_free_all(headerList);
    }

    if (res == CURLE_OK) {
        long httpCode = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &httpCode);
        response.statusCode = static_cast<int>(httpCode);
    } else if (res == CURLE_OPERATION_TIMEDOUT) {
        Logger::debug("general", "HTTP POST timed out", {{"url", url}});
        response.statusCode = 0;
    } else if (res == CURLE_COULDNT_CONNECT) {
        Logger::debug("general", "HTTP POST connection failed", {{"url", url}});
        response.statusCode = 0;
    } else {
        Logger::debug("general", "HTTP POST failed",
                      {{"url", url}, {"error", std::string(curl_easy_strerror(res))}});
        response.statusCode = 0;
    }

    return response;
}

} // namespace forge
