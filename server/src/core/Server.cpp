#include "Server.h"
#include "LoopQueue.h"
#include "FileStream.h"
#include "HttpParser.h"
#include "HttpResponse.h"
#include "WebSocket.h"
#include "../api/ActivityController.h"
#include "../api/ChatController.h"
#include "../auth/ApiTokenService.h"
#include "../auth/AuthService.h"
#include "../services/NotificationService.h"
#include "../services/SchedulerService.h"
#include "../services/SystemStatsService.h"
#include "../util/Constants.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"
#include "../util/MultipartStream.h"

#include <algorithm>
#include <arpa/inet.h>
#include <atomic>
#include <cerrno>
#include <csignal>
#include <cstring>
#include <sys/epoll.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

std::atomic<sig_atomic_t> g_running{1};

void signalHandler(int) { g_running.store(0); }

} // anonymous namespace

namespace forge {

Server::Server(const Config& config)
    : config_(config) {}

Server::~Server() {
    // Connection owns its fd via UniqueFd; clearing the map closes every socket.
    connections_.clear();
}

bool Server::run() {
    if (!initialize()) return false;
    runEventLoop();
    Logger::info("general", "Shutting down", {});
    return true;
}

void Server::shutdown() {
    running_ = false;
}

bool Server::initialize() {
    running_ = true;
    uploadSpoolDir_ = config_.get("storage_path", "./storage") + "/tmp/uploads";
    MultipartStream::cleanSpoolDir(uploadSpoolDir_);
    signal(SIGINT, signalHandler);
    signal(SIGTERM, signalHandler);
    signal(SIGPIPE, SIG_IGN);

    try {
        // create() now runs migrations internally (before building services), so
        // the schema exists by the time services and the admin bootstrap run.
        appCtx_ = AppContext::create(config_);
        appCtx_.bootstrapAdmin(config_);
    } catch (const std::exception& e) {
        Logger::error("general", "Failed to initialize application context",
                      {{"error", std::string(e.what())}});
        return false;
    }

    // Create WebSocketManager if auth is available
    if (appCtx_.authService) {
        appCtx_.wsManager = std::make_unique<WebSocketManager>(
            // ConnectionResolver
            [this](int fd) -> Connection* {
                auto it = connections_.find(fd);
                return it != connections_.end() ? &it->second : nullptr;
            },
            // EpollArmWriter
            [this](int fd) {
                epollModify(fd, EPOLLOUT | EPOLLIN);
            },
            // ConnectionCloser
            [this](int fd) {
                handleClose(fd);
            },
            *appCtx_.authService
        );

        appCtx_.wsManager->setMessageRateLimitConfig(
            config_.getInt("ws_rate_limit_max", constants::WS_RATE_LIMIT_MAX),
            config_.getInt("ws_rate_limit_refill", constants::WS_RATE_LIMIT_REFILL));
        appCtx_.wsManager->setAllowedOrigins(allowedOrigins(config_));
        appCtx_.wsManager->setAllowQueryToken(config_.getBool("ws_query_token", true));

        // T1: sign out everywhere ends that user's open sockets at once. The WS maps are
        // event-loop only, so the close is posted there (revokeAllSessions may run on a
        // worker); before the loop runs (tests, startup) nobody is connected anyway.
        {
            auto* wsMgr = appCtx_.wsManager.get();
            auto* loop = appCtx_.loopQueue.get();
            appCtx_.authService->setSignedOutEverywhereHook([wsMgr, loop](int userId) {
                if (!loop || !loop->attached()) return;
                loop->post([wsMgr, userId] {
                    wsMgr->closeUserConnections(
                        userId, std::chrono::duration_cast<std::chrono::seconds>(
                                    std::chrono::system_clock::now().time_since_epoch())
                                    .count());
                });
            });
        }

        if (appCtx_.chatService) {
            appCtx_.wsManager->setChatService(appCtx_.chatService.get());
        }

        // Wire WS broadcast into ChatController for REST-sent messages
        if (appCtx_.chatController) {
            auto* wsMgr = appCtx_.wsManager.get();
            appCtx_.chatController->setWebSocketBroadcast(
                [wsMgr](int channelId, const std::string& json, int excludeUserId) {
                    wsMgr->sendToChannelExcludeUser(channelId, json, excludeUserId);
                });
            appCtx_.chatController->setWebSocketSubscribe(
                [wsMgr](int userId, int channelId) {
                    wsMgr->subscribeUser(userId, channelId);
                });
            appCtx_.chatController->setWebSocketUnsubscribe(
                [wsMgr](int userId, int channelId) {
                    wsMgr->unsubscribeUser(userId, channelId);
                });
            appCtx_.chatController->setWebSocketSendToUser(
                [wsMgr](int userId, const std::string& json) {
                    wsMgr->sendToUser(userId, json);
                });
        }

        if (appCtx_.notificationService) {
            auto* wsMgr = appCtx_.wsManager.get();
            auto* ns = appCtx_.notificationService.get();
            ns->setSendToUser([wsMgr](int uid, const std::string& msg) {
                wsMgr->sendToUser(uid, msg);
            });
            ns->setIsUserOnline([wsMgr](int uid) {
                return wsMgr->isUserOnline(uid);
            });
            ns->setIsUserViewingChannel([wsMgr](int uid, int channelId) {
                return wsMgr->isUserViewingChannel(uid, channelId);
            });
            if (appCtx_.pushService) {
                ns->setPushService(appCtx_.pushService.get());
            }
            wsMgr->setNotificationService(ns);
        }
    }

    // Wire system stats connection counters
    if (appCtx_.systemStatsService) {
        appCtx_.systemStatsService->setConnectionCounter(
            [this]() { return static_cast<int>(connections_.size()); });
        if (appCtx_.wsManager) {
            auto* wsMgr = appCtx_.wsManager.get();
            appCtx_.systemStatsService->setWSConnectionCounter(
                [wsMgr]() { return static_cast<int>(wsMgr->getOnlineUserIds().size()); });
        }
    }

    // Wire system stats to WebSocket for broadcasting
    if (appCtx_.wsManager && appCtx_.systemStatsService) {
        appCtx_.wsManager->setSystemStatsService(appCtx_.systemStatsService.get());
    }
    lastStatsBroadcast_ = std::chrono::steady_clock::now();

    // Wire activity broadcast to WebSocket
    if (appCtx_.activityController && appCtx_.wsManager) {
        auto* wsMgr = appCtx_.wsManager.get();
        appCtx_.activityController->setActivityBroadcast(
            [wsMgr](int actorUserId, const std::string& json) {
                wsMgr->broadcastActivity(actorUserId, json);
            });
    }

    registerRoutes(router_, config_, appCtx_);

    // Start the scheduler worker now that the app context is fully built.
    if (appCtx_.schedulerService) {
        appCtx_.schedulerService->start();
    }

    if (!setupListenSocket()) return false;
    if (!setupEpoll()) return false;
    return true;
}

void Server::runEventLoop() {
    epoll_event events[MAX_EVENTS];

    while (running_ && g_running.load()) {
        int nfds = epoll_wait(epollFd_.get(), events, MAX_EVENTS, EPOLL_TIMEOUT_MS);

        if (nfds < 0) {
            if (errno == EINTR) continue;
            Logger::error("http", "epoll_wait failed", {{"error", strerror(errno)}});
            break;
        }

        for (int i = 0; i < nfds; i++) {
            int fd = events[i].data.fd;
            uint32_t ev = events[i].events;

            if (fd == listenFd_.get()) {
                handleAccept(fd, false);
            } else if (gamesListenFd_ && fd == gamesListenFd_.get()) {
                handleAccept(fd, true);
            } else if (appCtx_.loopQueue && fd == appCtx_.loopQueue->fd()) {
                appCtx_.loopQueue->drain();
            } else if (ev & (EPOLLERR | EPOLLHUP | EPOLLRDHUP)) {
                handleClose(fd);
            } else {
                // Handle both read and write events — they are not mutually exclusive.
                // Read first so incoming pongs are processed before deciding what to write.
                if (ev & EPOLLIN) {
                    handleRead(fd);
                    // handleRead may have closed the connection (WS close frame, error)
                    if (connections_.find(fd) == connections_.end()) continue;
                }
                if (ev & EPOLLOUT) {
                    handleWrite(fd);
                }
            }
        }

        checkTimeouts();
        Logger::flush();
    }

    // Graceful shutdown: stop accepting, drain in-flight, close connections
    if (appCtx_.loopQueue) appCtx_.loopQueue->setAttached(false);
    Logger::info("general", "Shutting down gracefully",
                 {{"in_flight", inFlightRequests_.load()}});
    listenFd_.reset();  // Stop accepting new connections
    gamesListenFd_.reset();

    // Stop the scheduler worker so no new handler work begins during drain.
    // (The dtor also stop()s — this is belt-and-suspenders for prompt shutdown.)
    if (appCtx_.schedulerService) {
        appCtx_.schedulerService->stop();
    }

    // Send WebSocket close frames (1001 Going Away)
    if (appCtx_.wsManager) {
        for (auto& [fd, conn] : connections_) {
            if (conn.state == ConnectionState::WebSocket) {
                appCtx_.wsManager->sendClose(fd, 1001);
            }
        }
    }

    // Drain in-flight requests for up to 5 seconds
    auto drainDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    while (inFlightRequests_.load() > 0 &&
           std::chrono::steady_clock::now() < drainDeadline) {
        epoll_event drainEvents[MAX_EVENTS];
        int nfds = epoll_wait(epollFd_.get(), drainEvents, MAX_EVENTS, 100);
        for (int i = 0; i < nfds; i++) {
            int fd = drainEvents[i].data.fd;
            uint32_t ev = drainEvents[i].events;
            if (ev & EPOLLOUT) handleWrite(fd);
            else if (ev & (EPOLLERR | EPOLLHUP)) handleClose(fd);
        }
    }
}

bool Server::setupListenSocket() {
    listenFd_ = openListener(config_.getInt("port", constants::DEFAULT_PORT), "main");
    if (!listenFd_) return false;
    const int gamesPort = config_.getInt("games_listen_port", 0);
    if (gamesPort > 0) {
        gamesListenFd_ = openListener(gamesPort, "games");
        if (!gamesListenFd_) return false;
        gamesOriginSplit_ = true;
    }
    return true;
}

UniqueFd Server::openListener(int port, const char* what) {
    UniqueFd fd(socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0));
    if (!fd) {
        Logger::error("http", "socket() failed", {{"error", strerror(errno)}});
        return {};
    }

    int opt = 1;
    if (setsockopt(fd.get(), SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt)) < 0) {
        Logger::warn("http", "setsockopt(SO_REUSEADDR) failed", {{"error", strerror(errno)}});
    }

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    std::string listenAddr = config_.get("listen_address", "127.0.0.1");
    addr.sin_port = htons(static_cast<uint16_t>(port));
    if (inet_pton(AF_INET, listenAddr.c_str(), &addr.sin_addr) != 1) {
        Logger::error("http", "Invalid listen_address", {{"address", listenAddr}});
        return {};
    }

    if (bind(fd.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        Logger::error("http", "bind() failed", {{"error", strerror(errno)}, {"port", port}});
        return {};
    }

    if (listen(fd.get(), constants::LISTEN_BACKLOG) < 0) {
        Logger::error("http", "listen() failed", {{"error", strerror(errno)}});
        return {};
    }

    Logger::info("general", "Server listening",
                 {{"address", listenAddr}, {"port", port}, {"listener", std::string(what)}});
    return fd;
}

bool Server::setupEpoll() {
    epollFd_.reset(epoll_create1(0));
    if (!epollFd_) {
        Logger::error("http", "epoll_create1 failed", {{"error", strerror(errno)}});
        return false;
    }

    if (!epollAdd(listenFd_.get(), EPOLLIN) ||
        (gamesListenFd_ && !epollAdd(gamesListenFd_.get(), EPOLLIN))) {
        Logger::error("http", "Failed to add listen socket to epoll", {});
        return false;
    }

    // Work finished on other threads comes back through this (audit A-18).
    if (appCtx_.loopQueue && appCtx_.loopQueue->fd() >= 0 &&
        epollAdd(appCtx_.loopQueue->fd(), EPOLLIN)) {
        appCtx_.loopQueue->setAttached(true);
    }

    return true;
}

void Server::handleAccept(int listenFd, bool gamesListener) {
    int maxConnections = config_.getInt("max_connections", constants::DEFAULT_MAX_CONNECTIONS);
    while (true) {
        sockaddr_in clientAddr{};
        socklen_t clientLen = sizeof(clientAddr);
        int clientFd = accept4(listenFd, reinterpret_cast<sockaddr*>(&clientAddr),
                               &clientLen, SOCK_NONBLOCK);

        if (clientFd < 0) {
            if (errno == EAGAIN) break;
            Logger::error("http", "accept4 failed", {{"error", strerror(errno)}});
            break;
        }

        if (static_cast<int>(connections_.size()) >= maxConnections) {
            Logger::warn("http", "Max connections reached, rejecting",
                         {{"max", maxConnections}});
            close(clientFd);
            continue;
        }

        if (!epollAdd(clientFd, EPOLLIN)) {
            close(clientFd);
            continue;
        }

        auto [it, inserted] = connections_.emplace(clientFd, Connection(clientFd));
        if (inserted) {
            it->second.id = ++nextConnId_;
            char ipBuf[INET_ADDRSTRLEN];
            inet_ntop(AF_INET, &clientAddr.sin_addr, ipBuf, sizeof(ipBuf));
            it->second.clientIp = ipBuf;
            it->second.gamesListener = gamesListener;
            it->second.parser.setUploadSpoolDir(uploadSpoolDir_);
        }
    }
}

void Server::handleRead(int fd) {
    auto it = connections_.find(fd);
    if (it == connections_.end()) {
        handleClose(fd);
        return;
    }

    Connection& conn = it->second;
    conn.touch();

    // Branch for WebSocket connections
    if (conn.state == ConnectionState::WebSocket) {
        handleWebSocketRead(fd, conn);
        return;
    }

    while (true) {
        size_t space = conn.freeReadSpace();
        if (space == 0) {
            Logger::warn("http", "Read buffer full, closing connection", {{"fd", fd}});
            handleClose(fd);
            return;
        }

        ssize_t n = recv(fd, conn.readBuffer.data() + conn.readPos, space, 0);

        if (n < 0) {
            if (errno == EAGAIN) break;
            handleClose(fd);
            return;
        }

        if (n == 0) {
            handleClose(fd);
            return;
        }

        conn.readPos += static_cast<size_t>(n);
        if (!drainReadBuffer(fd)) return;
    }
}

bool Server::drainReadBuffer(int fd) {
    // readBuffer[0, readPos) holds bytes the parser has not seen yet. A request's leftover
    // bytes (the next pipelined request, fix-list item 29) stay there through
    // Connection::reset() and are parsed here once the response before them is done.
    while (true) {
        auto it = connections_.find(fd);
        if (it == connections_.end()) return false;
        Connection& conn = it->second;

        if (conn.state == ConnectionState::WebSocket) {
            // Frames the client sent right behind its upgrade request.
            if (conn.readPos > 0 && appCtx_.wsManager) {
                size_t len = conn.readPos;
                conn.readPos = 0;
                appCtx_.wsManager->onData(conn, conn.readBuffer.data(), len);
            }
            return false;
        }
        if (conn.state != ConnectionState::Reading) return false;
        if (conn.readPos == 0) return true;

        size_t consumed = conn.parser.feed({conn.readBuffer.data(), conn.readPos});
        size_t unconsumed = conn.readPos - consumed;
        if (unconsumed > 0 && consumed > 0) {
            std::memmove(conn.readBuffer.data(), conn.readBuffer.data() + consumed, unconsumed);
        }
        conn.readPos = unconsumed;

        if (conn.parser.isError()) {
            writeErrorResponse(conn, buildParserErrorResponse(conn.parser.errorMessage()));
            epollModify(fd, EPOLLOUT);
            return false;
        }

        if (conn.parser.isComplete()) {
            processRequest(conn);  // answers, then finishResponse() resets or closes
            continue;
        }

        // Headers in, body not yet: a client waiting on `Expect: 100-continue` gets its
        // answer now instead of waiting out its own timeout (curl: 1 s; fix list 31).
        if (!conn.continueAnswered && conn.parser.expectsContinue() && !answerExpectContinue(conn)) {
            epollModify(fd, EPOLLOUT);
            return false;
        }

        // The parser takes every byte until its request is complete.
        if (unconsumed > 0) {
            Logger::warn("http", "Parser stalled, closing connection", {{"fd", fd}});
            handleClose(fd);
            return false;
        }
        return true;
    }
}

void Server::handleWebSocketRead(int fd, Connection& conn) {
    if (!appCtx_.wsManager) {
        handleClose(fd);
        return;
    }

    while (true) {
        size_t space = conn.freeReadSpace();
        if (space == 0) {
            Logger::warn("ws", "Read buffer full, closing WS connection", {{"fd", fd}});
            handleClose(fd);
            return;
        }

        ssize_t n = recv(fd, conn.readBuffer.data() + conn.readPos, space, 0);

        if (n < 0) {
            if (errno == EAGAIN) break;
            Logger::info("ws", "WS recv error", {{"fd", fd}, {"errno", errno}, {"error", strerror(errno)}});
            handleClose(fd);
            return;
        }

        if (n == 0) {
            Logger::info("ws", "WS recv EOF (peer closed TCP)", {{"fd", fd}});
            handleClose(fd);
            return;
        }

        Logger::info("ws", "WS recv data", {{"fd", fd}, {"bytes", static_cast<int>(n)}});

        // Feed all received bytes to the WS manager
        appCtx_.wsManager->onData(conn, conn.readBuffer.data() + conn.readPos,
                                  static_cast<size_t>(n));
        // onData may have closed the connection (protocol error, close frame)
        if (connections_.find(fd) == connections_.end()) {
            Logger::info("ws", "WS connection closed by onData (close frame or protocol error)", {{"fd", fd}});
            return;
        }
        // WS manager copies what it needs; buffer can be reused
        conn.readPos = 0;
    }
}

void Server::finishResponse(int fd) {
    auto it = connections_.find(fd);
    if (it == connections_.end()) return;
    Connection& conn = it->second;

    if (conn.state == ConnectionState::WebSocket) {
        // WS connection: clear written data, switch back to EPOLLIN
        conn.writeBuffer.clear();
        conn.writePos = 0;
        epollModify(fd, EPOLLIN);
        return;
    }
    if (conn.state == ConnectionState::Closing || !conn.keepAlive) {
        handleClose(fd);
    } else {
        conn.reset();
        epollModify(fd, EPOLLIN);
    }
}

void Server::handleWrite(int fd) {
    auto it = connections_.find(fd);
    if (it == connections_.end()) {
        handleClose(fd);
        return;
    }

    Connection& conn = it->second;
    conn.touch();

    auto result = flushConnection(conn);
    if (result == FlushResult::WouldBlock) {
        return;  // stay in EPOLLOUT
    }
    if (result == FlushResult::Error) {
        handleClose(fd);
        return;
    }

    finishResponse(fd);
    // A pipelined request may already sit in the read buffer; epoll won't report it.
    drainReadBuffer(fd);
}

void Server::handleClose(int fd) {
    // Clean up WebSocket tracking before erasing connection
    if (appCtx_.wsManager) {
        auto it = connections_.find(fd);
        if (it != connections_.end() && it->second.state == ConnectionState::WebSocket) {
            appCtx_.wsManager->removeConnection(fd);
        }
    }
    epollRemove(fd);
    connections_.erase(fd);  // ~Connection closes the fd via UniqueFd
}

void Server::checkTimeouts() {
    int timeoutSecs = config_.getInt("connection_timeout_seconds", constants::DEFAULT_TIMEOUT_SECONDS);
    auto now = std::chrono::steady_clock::now();
    std::vector<int> expired;

    for (auto& [fd, conn] : connections_) {
        // Skip WebSocket connections — they use ping/pong instead
        if (conn.state == ConnectionState::WebSocket) continue;

        auto elapsed = std::chrono::duration_cast<std::chrono::seconds>(
            now - conn.lastActivity).count();
        if (elapsed >= timeoutSecs) {
            expired.push_back(fd);
        }
    }

    for (int fd : expired) {
        Logger::debug("http", "Connection timed out", {{"fd", fd}});
        handleClose(fd);
    }

    // WebSocket: send deferred initial frames for newly upgraded connections
    if (appCtx_.wsManager) {
        for (auto& [fd, conn] : connections_) {
            if (conn.state == ConnectionState::WebSocket && conn.wsState &&
                conn.wsState->needsInitialFrames) {
                appCtx_.wsManager->sendInitialFrames(conn, fd);
            }
        }
    }

    // WebSocket: send pings and close stale connections
    if (appCtx_.wsManager) {
        appCtx_.wsManager->sendPings();
        auto stale = appCtx_.wsManager->getStaleConnections(WebSocketManager::STALE_TIMEOUT);
        // Pages that navigated away can leave a socket that still answers
        // protocol pings (seen behind tailscale serve) but whose JS is gone;
        // it would keep its focused chat channel and suppress notifications.
        auto appStale = appCtx_.wsManager->getAppHeartbeatStaleConnections(
            WebSocketManager::APP_HEARTBEAT_TIMEOUT);
        stale.insert(stale.end(), appStale.begin(), appStale.end());
        auto authGone = appCtx_.wsManager->expireAuth(
            std::chrono::duration_cast<std::chrono::seconds>(
                std::chrono::system_clock::now().time_since_epoch()).count());
        stale.insert(stale.end(), authGone.begin(), authGone.end());
        std::sort(stale.begin(), stale.end());
        stale.erase(std::unique(stale.begin(), stale.end()), stale.end());
        for (int fd : stale) {
            Logger::debug("ws", "WebSocket connection stale, closing", {{"fd", fd}});
            handleClose(fd);
        }
    }

    if (appCtx_.authRateLimiter) {
        appCtx_.authRateLimiter->cleanup();
    }
    if (appCtx_.generalRateLimiter) {
        appCtx_.generalRateLimiter->cleanup();
    }
    if (appCtx_.authService) {
        appCtx_.authService->loginLockout().cleanup();
        appCtx_.authService->accountCeiling().cleanup();
    }

    // Stats broadcast every 5 seconds
    if (appCtx_.wsManager) {
        auto now2 = std::chrono::steady_clock::now();
        auto statElapsed = std::chrono::duration_cast<std::chrono::seconds>(
            now2 - lastStatsBroadcast_);
        if (statElapsed.count() >= 5) {
            appCtx_.wsManager->broadcastStats();
            lastStatsBroadcast_ = now2;
        }
    }
}

void Server::processRequest(Connection& conn) {
    const HttpRequest& request = conn.parser.request();

    RequestContext ctx{request, conn};
    ctx.requestId = Crypto::generateRequestId();
    ctx.startTime = std::chrono::steady_clock::now();
    if (appCtx_.loopQueue && appCtx_.loopQueue->attached()) ctx.deferrer = this;

    inFlightRequests_.fetch_add(1);
    try {
        // Audit S-03: with a games origin, game code is served from it alone, and it
        // serves nothing else (no API, no app, no WebSocket).
        if (gamesOriginSplit_ && conn.gamesListener != isGamesPath(request.path)) {
            auto nf = HttpResponse::notFound("Not found");
            nf.setHeader("X-Content-Type-Options", "nosniff");
            ctx.respond(std::move(nf));
        } else {
            router_.dispatch(ctx);
        }
    } catch (const std::exception& e) {
        Logger::error("http", "Unhandled exception in request handler",
                      {{"method", request.method}, {"path", request.pathForLog()},
                       {"request_id", ctx.requestId}, {"error", std::string(e.what())}});
        ctx.respond(HttpResponse::serverError("Internal Server Error"));
    } catch (...) {
        Logger::error("http", "Unknown exception in request handler",
                      {{"method", request.method}, {"path", request.pathForLog()},
                       {"request_id", ctx.requestId}});
        ctx.respond(HttpResponse::serverError("Internal Server Error"));
    }
    inFlightRequests_.fetch_sub(1);

    if (ctx.held) return;  // parked: resume() answers it (audit A-18)
    sendResponse(conn);
}

void Server::sendResponse(Connection& conn) {
    int fd = conn.fdRaw();
    auto result = flushConnection(conn);
    if (result == FlushResult::WouldBlock) {
        epollModify(fd, EPOLLOUT);
        return;
    }
    if (result == FlushResult::Error) {
        // For WebSocket upgrades, a flush error means the peer closed before we
        // finished sending (common with React StrictMode double-mount).
        // Don't close immediately — let the epoll loop detect the dead peer.
        if (conn.state == ConnectionState::WebSocket) {
            Logger::debug("ws", "Flush error after upgrade, peer likely closed",
                          {{"fd", fd}});
            epollModify(fd, EPOLLIN);
            return;
        }
        handleClose(fd);
        return;
    }

    finishResponse(fd);
}

ReplyHandle Server::hold(RequestContext& ctx) {
    Connection& conn = ctx.connection;
    conn.held = std::make_unique<HeldRequest>(HeldRequest::from(ctx));
    conn.state = ConnectionState::Waiting;
    ctx.held = true;
    // Read nothing more until the answer is out; still hear the peer hang up.
    epollModify(conn.fdRaw(), EPOLLRDHUP);
    return ReplyHandle{conn.fdRaw(), conn.id};
}

void Server::resume(ReplyHandle handle, std::function<void(RequestContext&)> then) {
    auto it = connections_.find(handle.fd);
    if (it == connections_.end() || it->second.id != handle.connId ||
        it->second.state != ConnectionState::Waiting || !it->second.held) {
        Logger::debug("http", "Parked request's connection is gone; answer dropped",
                      {{"fd", handle.fd}});
        return;
    }
    Connection& conn = it->second;
    conn.touch();
    RequestContext ctx{conn.parser.request(), conn};
    conn.held->restoreInto(ctx);
    auto onAnswered = std::move(conn.held->onAnswered);
    conn.held.reset();
    conn.state = ConnectionState::Reading;
    ctx.deferrer = this;

    inFlightRequests_.fetch_add(1);
    try {
        then(ctx);
    } catch (const std::exception& e) {
        Logger::error("http", "Unhandled exception finishing a parked request",
                      {{"path", ctx.request.pathForLog()}, {"request_id", ctx.requestId},
                       {"error", std::string(e.what())}});
        if (!ctx.held) ctx.respond(HttpResponse::serverError("Internal Server Error"));
    }
    inFlightRequests_.fetch_sub(1);
    if (ctx.held) return;  // parked again
    if (ctx.responseStatus == 0) {
        Logger::error("http", "Parked request finished without an answer",
                      {{"path", ctx.request.pathForLog()}, {"request_id", ctx.requestId}});
        ctx.respond(HttpResponse::serverError("Internal Server Error"));
    }
    logRequestCompleted(ctx);
    for (auto& fn : onAnswered) {
        try {
            fn(ctx);
        } catch (const std::exception& e) {
            Logger::error("http", "whenAnswered callback threw", {{"error", std::string(e.what())}});
        }
    }

    const int fd = conn.fdRaw();
    sendResponse(conn);
    // A pipelined request may already sit in the read buffer.
    drainReadBuffer(fd);
}

std::optional<HttpResponse> Server::expectContinueRefusal(const HttpRequest& request,
                                                          AuthService* auth) {
    const std::string& path = request.path;
    if (path.rfind("/api/", 0) != 0 || path.rfind("/api/v1/auth/", 0) == 0) return std::nullopt;
    std::string token;
    const std::string header = request.getHeader("authorization");
    if (header.size() > constants::BEARER_PREFIX_LENGTH &&
        header.compare(0, constants::BEARER_PREFIX_LENGTH, constants::BEARER_PREFIX) == 0) {
        token = header.substr(constants::BEARER_PREFIX_LENGTH);
    } else if (auto it = request.queryParams.find("token"); it != request.queryParams.end()) {
        // Same rule as the auth middleware: a media token is read-only (never a body),
        // and a full access token only while query_access_token allows it.
        if (auth && !ApiTokenService::looksLikeApiToken(it->second) && !auth->allowQueryAccessToken()) {
            return HttpResponse::unauthorized("Invalid or expired token");
        }
        token = it->second;
    }
    if (token.empty()) return HttpResponse::unauthorized("Missing or invalid Authorization header");
    // API tokens need a database lookup and a scope check: the route's own middleware does it.
    if (ApiTokenService::looksLikeApiToken(token) || !auth) return std::nullopt;
    if (!auth->validateAccessToken(token)) return HttpResponse::unauthorized("Invalid or expired token");
    return std::nullopt;
}

bool Server::answerExpectContinue(Connection& conn) {
    conn.continueAnswered = true;
    auto refusal = expectContinueRefusal(conn.parser.request(), appCtx_.authService.get());
    if (refusal) {
        HttpResponse response = std::move(*refusal);
        response.setHeader("X-Request-Id", Crypto::generateRequestId());
        response.setHeader("Connection", "close");
        response.setHeader("Access-Control-Allow-Origin",
                           corsOriginFor(allowedOrigins(config_), conn.parser.request().getHeader("origin")));
        response.setHeader("Vary", "Origin");
        response.setHeader("Access-Control-Allow-Credentials", "true");
        Logger::debug("http", "Expect: 100-continue refused before the body",
                      {{"path", conn.parser.request().path}, {"status", response.statusCode}});
        writeErrorResponse(conn, std::move(response));
        return false;
    }
    // Nothing else is queued: the connection is reading, so earlier responses are sent.
    static constexpr char kContinue[] = "HTTP/1.1 100 Continue\r\n\r\n";
    ssize_t n = ::send(conn.fdRaw(), kContinue, sizeof(kContinue) - 1, MSG_NOSIGNAL);
    if (n != static_cast<ssize_t>(sizeof(kContinue) - 1)) {
        // A full socket buffer on a fresh request is unlikely; the client then just waits
        // out its own timeout and sends the body anyway, as before.
        Logger::debug("http", "100 Continue not sent", {{"fd", conn.fdRaw()}, {"sent", static_cast<int>(n)}});
    }
    return true;
}

HttpResponse Server::buildParserErrorResponse(const std::string& errorMessage) {
    // A body over the route's cap is refused from its Content-Length, before any of it is
    // read (and before `100 Continue`, so a waiting client never sends it).
    HttpResponse response = errorMessage == "Body too large" ? HttpResponse::payloadTooLarge(errorMessage)
                                                             : HttpResponse::badRequest(errorMessage);
    response.setHeader("X-Request-Id", Crypto::generateRequestId());
    response.setHeader("Connection", "close");
    // The request may not have parsed, so no Origin to match: the first allowed origin.
    response.setHeader("Access-Control-Allow-Origin", allowedOrigins(config_).front());
    response.setHeader("Access-Control-Allow-Credentials", "true");
    return response;
}

void Server::writeErrorResponse(Connection& conn, HttpResponse response) {
    std::string serialized = response.serialize();
    conn.writeBuffer.clear();
    conn.writePos = 0;
    conn.appendWrite(serialized);
    conn.state = ConnectionState::Writing;
    conn.keepAlive = false;
}

FlushResult Server::flushConnection(Connection& conn) {
    while (true) {
        while (!conn.writeComplete()) {
            // Headers ahead of a sendfile body: MSG_MORE lets the kernel put them in the
            // same packet as the first file bytes instead of a packet of their own.
            int flags = MSG_NOSIGNAL;
            if (conn.streamSource.active() && conn.streamSource.fileFd) flags |= MSG_MORE;
            ssize_t n = send(conn.fdRaw(), conn.writeBuffer.data() + conn.writePos,
                             conn.freeWriteSpace(), flags);

            if (n < 0) {
                if (errno == EAGAIN) return FlushResult::WouldBlock;
                Logger::debug("http", "send() failed in flushConnection",
                              {{"fd", conn.fdRaw()}, {"errno", errno}, {"error", strerror(errno)}});
                return FlushResult::Error;
            }

            conn.writePos += static_cast<size_t>(n);
        }

        if (conn.streamSource.active() && conn.streamSource.fileFd) {
            conn.writeBuffer.clear();
            conn.writePos = 0;
            auto step = sendFileChunk(conn.fdRaw(), conn.streamSource, conn.writeBuffer);
            if (step == FileSendStep::WouldBlock) return FlushResult::WouldBlock;
            if (step == FileSendStep::Error) return FlushResult::Error;
            continue;  // anything pread() put in writeBuffer is sent at the loop's top
        }

        if (conn.streamSource.active()) {
            conn.writeBuffer.clear();
            conn.writePos = 0;

            size_t toRead = std::min(conn.streamSource.remaining, constants::FILE_CHUNK_SIZE);
            conn.writeBuffer.resize(toRead);
            conn.streamSource.file.read(conn.writeBuffer.data(),
                                         static_cast<std::streamsize>(toRead));
            auto bytesRead = conn.streamSource.file.gcount();
            conn.writeBuffer.resize(static_cast<size_t>(bytesRead));
            conn.streamSource.remaining -= static_cast<size_t>(bytesRead);

            if (conn.streamSource.remaining == 0 || bytesRead == 0) {
                conn.streamSource.close();
            }

            continue;
        }

        return FlushResult::Flushed;
    }
}

bool Server::epollAdd(int fd, uint32_t events) {
    epoll_event ev{};
    ev.events = events;
    ev.data.fd = fd;
    return epoll_ctl(epollFd_.get(), EPOLL_CTL_ADD, fd, &ev) == 0;
}

bool Server::epollModify(int fd, uint32_t events) {
    epoll_event ev{};
    ev.events = events;
    ev.data.fd = fd;
    return epoll_ctl(epollFd_.get(), EPOLL_CTL_MOD, fd, &ev) == 0;
}

bool Server::epollRemove(int fd) {
    return epoll_ctl(epollFd_.get(), EPOLL_CTL_DEL, fd, nullptr) == 0;
}

} // namespace forge
