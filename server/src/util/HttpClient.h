#pragma once

#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace forge {

struct HttpClientResponse {
    int statusCode = 0;
    std::string body;
    std::unordered_map<std::string, std::string> headers;
};

class HttpClient {
public:
    HttpClient();
    ~HttpClient();

    HttpClient(const HttpClient&) = delete;
    HttpClient& operator=(const HttpClient&) = delete;

    HttpClientResponse get(const std::string& url,
                           const std::vector<std::pair<std::string, std::string>>& headers = {},
                           int timeoutSeconds = 10);

    HttpClientResponse post(const std::string& url,
                            const std::string& body,
                            const std::vector<std::pair<std::string, std::string>>& headers = {},
                            int timeoutSeconds = 10);

    void setDefaultHeader(const std::string& name, const std::string& value);

    // For URLs a user typed (RSS feeds): connect only to public addresses, so a
    // member cannot make the server probe loopback, LAN or tailnet services (audit
    // S-5). The check runs on the resolved IP at connect time, so redirects and
    // DNS rebinding are covered too. Also limits get() to http/https.
    void setPublicOnly(bool on) { publicOnly_ = on; }
    // Abort get() once the body passes this many bytes (0 = no limit).
    void setMaxBodyBytes(size_t n) { maxBodyBytes_ = n; }

    // True for an address a public-only client may connect to. `addr` is a
    // sockaddr_in or sockaddr_in6. Exposed for tests.
    static bool isPublicAddress(const void* addr);

private:
    void* curl_;  // CURL* — opaque to avoid leaking curl headers
    std::vector<std::pair<std::string, std::string>> defaultHeaders_;
    bool publicOnly_ = false;
    size_t maxBodyBytes_ = 0;

    static size_t writeCallback(char* ptr, size_t size, size_t nmemb, void* userdata);
    static size_t headerCallback(char* ptr, size_t size, size_t nmemb, void* userdata);
};

} // namespace forge
