#pragma once

#include <atomic>
#include <chrono>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Connection.h"
#include "core/HttpParser.h"

namespace forge::test {

// ─── Response completeness check ───────────────────────────

inline bool isResponseComplete(const std::string& response) {
    auto headerEnd = response.find("\r\n\r\n");
    if (headerEnd == std::string::npos) return false;

    size_t bodyStart = headerEnd + 4;
    std::string headers = response.substr(0, headerEnd);

    // Case-insensitive Content-Length search
    auto clPos = headers.find("Content-Length: ");
    if (clPos == std::string::npos)
        clPos = headers.find("content-length: ");
    if (clPos == std::string::npos)
        return false;  // No Content-Length, can't determine completeness

    size_t valStart = clPos + 16;  // length of "Content-Length: " or "content-length: "
    size_t valEnd = headers.find("\r\n", valStart);
    if (valEnd == std::string::npos) valEnd = headers.size();
    size_t contentLength = std::stoul(headers.substr(valStart, valEnd - valStart));
    return response.size() >= bodyStart + contentLength;
}

// ─── TCP connection ─────────────────────────────────────────

inline int connect_to_server(int port) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return -1;

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return -1;
    }
    return sock;
}

// ─── Full HTTP request (connect, send, receive, close) ──────

inline std::string send_http_request(int port, const std::string& request,
                                     int timeoutMs = 5000) {
    int sock = connect_to_server(port);
    if (sock < 0) return "";

    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    if (sent < 0) {
        close(sock);
        return "";
    }

    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);

    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        if (isResponseComplete(response)) break;
    }

    close(sock);
    return response;
}

// ─── Keep-alive request on existing socket ──────────────────

inline int send_http_request_keepalive(int sock, const std::string& request,
                                       std::string& response, int timeoutMs = 3000) {
    response.clear();
    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    if (sent < 0) return -1;

    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);

    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) return -1;
        response.append(buf, static_cast<size_t>(n));

        if (isResponseComplete(response)) break;
    }

    return 0;
}

// ─── Receive full response on existing socket ───────────────

inline std::string recv_full_response(int sock, int timeoutMs = 5000) {
    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);

    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        if (isResponseComplete(response)) break;
    }
    return response;
}

// ─── Wait for server to accept TCP connections ──────────────

inline bool wait_for_server(int port, int maxWaitMs = 5000) {
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(maxWaitMs);

    while (std::chrono::steady_clock::now() < deadline) {
        int sock = connect_to_server(port);
        if (sock >= 0) {
            close(sock);
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return false;
}

// ─── Server thread guard ────────────────────────────────────

// Shuts the server down and joins its thread when the test scope ends, even
// when a REQUIRE throws first. Without it a joinable std::thread is destroyed
// during unwinding, std::terminate aborts forge-tests, and every later test
// case is silently not run. A no-op if the test already joined the thread.
class ServerThreadGuard {
public:
    ServerThreadGuard(std::function<void()> shutdown, std::thread& thread)
        : shutdown_(std::move(shutdown)), thread_(thread) {}
    ~ServerThreadGuard() {
        if (thread_.joinable()) {
            shutdown_();
            thread_.join();
        }
    }
    ServerThreadGuard(const ServerThreadGuard&) = delete;
    ServerThreadGuard& operator=(const ServerThreadGuard&) = delete;

private:
    std::function<void()> shutdown_;
    std::thread& thread_;
};

// ─── Local stub HTTP upstream ───────────────────────────────

// A minimal HTTP/1.1 server on 127.0.0.1 (ephemeral port) that stands in for
// an external API, so tests never touch the real network. Each connection
// gets one response from `handler(requestTarget)`, then is closed. Records
// every request line ("GET /v1/search?name=... HTTP/1.1") for assertions.
class StubHttpServer {
public:
    struct Reply {
        int status = 200;
        std::string body;
    };
    using Handler = std::function<Reply(const std::string& target)>;

    explicit StubHttpServer(Handler handler) : handler_(std::move(handler)) {
        listener_ = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
        if (listener_ < 0) return;
        int one = 1;
        setsockopt(listener_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port = 0;
        socklen_t len = sizeof(addr);
        if (bind(listener_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            listen(listener_, 16) != 0 ||
            getsockname(listener_, reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            close(listener_);
            listener_ = -1;
            return;
        }
        port_ = ntohs(addr.sin_port);
        thread_ = std::thread([this] { loop(); });
    }

    ~StubHttpServer() {
        stop_ = true;
        if (thread_.joinable()) thread_.join();
        if (listener_ >= 0) close(listener_);
    }

    StubHttpServer(const StubHttpServer&) = delete;
    StubHttpServer& operator=(const StubHttpServer&) = delete;

    bool ok() const { return listener_ >= 0; }
    int port() const { return port_; }
    std::string baseUrl() const { return "http://127.0.0.1:" + std::to_string(port_); }
    int hits() const { return hits_.load(); }
    std::vector<std::string> requestLines() const {
        std::lock_guard<std::mutex> lock(mu_);
        return requestLines_;
    }

private:
    void loop() {
        while (!stop_) {
            pollfd pfd{listener_, POLLIN, 0};
            if (poll(&pfd, 1, 50) <= 0) continue;
            int fd = accept(listener_, nullptr, nullptr);
            if (fd < 0) continue;
            serve(fd);
            close(fd);
        }
    }

    void serve(int fd) {
        std::string req;
        char buf[4096];
        auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        while (req.find("\r\n\r\n") == std::string::npos &&
               std::chrono::steady_clock::now() < deadline) {
            pollfd pfd{fd, POLLIN, 0};
            if (poll(&pfd, 1, 100) <= 0) continue;
            ssize_t n = ::recv(fd, buf, sizeof(buf), 0);
            if (n <= 0) break;
            req.append(buf, static_cast<size_t>(n));
        }
        std::string line = req.substr(0, req.find("\r\n"));
        auto sp1 = line.find(' ');
        auto sp2 = line.find(' ', sp1 == std::string::npos ? 0 : sp1 + 1);
        std::string target = (sp1 == std::string::npos || sp2 == std::string::npos)
                                 ? "" : line.substr(sp1 + 1, sp2 - sp1 - 1);
        {
            std::lock_guard<std::mutex> lock(mu_);
            requestLines_.push_back(line);
        }
        hits_++;
        Reply r = handler_(target);
        std::string resp = "HTTP/1.1 " + std::to_string(r.status) + " Stub\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(r.body.size()) + "\r\n"
                           "Connection: close\r\n\r\n" + r.body;
        size_t off = 0;
        while (off < resp.size()) {
            ssize_t n = ::send(fd, resp.data() + off, resp.size() - off, MSG_NOSIGNAL);
            if (n <= 0) break;
            off += static_cast<size_t>(n);
        }
    }

    Handler handler_;
    int listener_ = -1;
    int port_ = 0;
    std::atomic<bool> stop_{false};
    std::atomic<int> hits_{0};
    mutable std::mutex mu_;
    std::vector<std::string> requestLines_;
    std::thread thread_;
};

// ─── Response parsing ───────────────────────────────────────

inline int get_response_status(const std::string& response) {
    auto space1 = response.find(' ');
    if (space1 == std::string::npos) return -1;
    auto space2 = response.find(' ', space1 + 1);
    if (space2 == std::string::npos) return -1;
    try {
        return std::stoi(response.substr(space1 + 1, space2 - space1 - 1));
    } catch (...) {
        return -1;
    }
}

inline std::string get_response_body(const std::string& response) {
    auto pos = response.find("\r\n\r\n");
    if (pos == std::string::npos) return "";
    return response.substr(pos + 4);
}

inline std::string extract_set_cookie_value(const std::string& response,
                                            const std::string& name) {
    std::string search = name + "=";
    auto setCookiePos = response.find("Set-Cookie:");
    if (setCookiePos == std::string::npos) return "";
    auto lineEnd = response.find("\r\n", setCookiePos);
    std::string cookieLine = response.substr(setCookiePos + 12, lineEnd - setCookiePos - 12);
    auto valPos = cookieLine.find(search);
    if (valPos == std::string::npos) return "";
    auto valStart = valPos + search.size();
    auto valEnd = cookieLine.find(';', valStart);
    if (valEnd == std::string::npos) valEnd = cookieLine.size();
    return cookieLine.substr(valStart, valEnd - valStart);
}

// ─── Request factory (for unit tests) ───────────────────────

inline HttpRequest makeRequest(const std::string& method, const std::string& path) {
    HttpRequest req;
    req.method = method;
    req.path = path;
    req.httpVersion = "HTTP/1.1";
    return req;
}

} // namespace forge::test
