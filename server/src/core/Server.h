#pragma once

#include "AppContext.h"
#include "Connection.h"
#include "HttpResponse.h"
#include "Middleware.h"
#include "Router.h"
#include "../util/Config.h"
#include "../util/UniqueFd.h"

#include <atomic>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>

namespace forge {

class WebSocketManager;
class AuthService;

enum class FlushResult { Flushed, WouldBlock, Error };

class Server : public Deferrer {
public:
    explicit Server(const Config& config);
    ~Server();
    Server(const Server&) = delete;
    Server& operator=(const Server&) = delete;

    // False when startup failed (e.g. the database stayed unreachable, E7); main exits 1.
    bool run();
    void shutdown();

    // Fix list 31: the final answer to an `Expect: 100-continue` request whose headers
    // already fail, or nullopt to send `100 Continue`. Every /api route except /api/v1/auth/*
    // needs a login, so one without a bearer (header or ?token=), or with a login token
    // `auth` refuses, gets 401 before its body is sent. API tokens and the route's own
    // checks are left to the normal dispatch. `auth` may be null (no database).
    static std::optional<HttpResponse> expectContinueRefusal(const HttpRequest& request,
                                                             AuthService* auth);

private:
    bool initialize();
    void runEventLoop();

    bool setupListenSocket();
    // One listening socket on listen_address:port; empty on failure (logged).
    UniqueFd openListener(int port, const char* what);
    bool setupEpoll();

    void handleAccept(int listenFd, bool gamesListener);
    void handleRead(int fd);
    // Feed the bytes waiting in the read buffer to the parser and answer every request they
    // complete (pipelining: one packet can hold several). True while the connection still
    // waits for more bytes; false when it closed, is writing, or became a WebSocket.
    bool drainReadBuffer(int fd);
    void handleWebSocketRead(int fd, Connection& conn);
    void handleWrite(int fd);
    void handleClose(int fd);
    void checkTimeouts();

    void processRequest(Connection& conn);
    // Flush the answer just written and reset or close the connection.
    void sendResponse(Connection& conn);

    // Deferrer (audit A-18): park a request, answer it later on the loop.
    ReplyHandle hold(RequestContext& ctx) override;
    void resume(ReplyHandle handle, std::function<void(RequestContext&)> then) override;
    void writeErrorResponse(Connection& conn, HttpResponse response);
    HttpResponse buildParserErrorResponse(const std::string& errorMessage);
    // Answers `Expect: 100-continue` once per request (fix list 31). False when it wrote a
    // final error instead (the connection then closes after writing it).
    bool answerExpectContinue(Connection& conn);
    FlushResult flushConnection(Connection& conn);
    void finishResponse(int fd);

    bool epollAdd(int fd, uint32_t events);
    bool epollModify(int fd, uint32_t events);
    bool epollRemove(int fd);

    Config config_;
    // Lifetime: appCtx_ must outlive router_ because middleware captures pointers
    // into appCtx_ members (e.g. RateLimiter). C++ destroys fields in reverse
    // declaration order, so appCtx_ before router_ here is correct.
    AppContext appCtx_;
    Router router_;

    UniqueFd listenFd_;
    // Audit S-03: games_listen_port > 0 opens a second listener for the games origin
    // (tailscale serve --https=8443 -> it). Connections from it get /games/* only.
    UniqueFd gamesListenFd_;
    bool gamesOriginSplit_ = false;
    UniqueFd epollFd_;
    std::unordered_map<int, Connection> connections_;
    // Single-shot uploads stream here (fix-list item 30): <storage_path>/tmp/uploads, so
    // moving the file into storage is a rename on the same filesystem.
    std::string uploadSpoolDir_;

    std::atomic<bool> running_{false};
    std::atomic<int> inFlightRequests_{0};
    uint64_t nextConnId_ = 0;
    std::chrono::steady_clock::time_point lastStatsBroadcast_;

    static constexpr int MAX_EVENTS = 64;
    static constexpr int EPOLL_TIMEOUT_MS = 1000;
};

} // namespace forge
