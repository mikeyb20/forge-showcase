#pragma once

#include <array>
#include <chrono>
#include <cstdint>
#include <cstddef>
#include <fstream>
#include <memory>
#include <sys/types.h>
#include <vector>

#include "HttpParser.h"
#include "../util/UniqueFd.h"

namespace forge {

struct WebSocketState;
struct HeldRequest;

// Waiting: a request was parked (audit A-18) and its answer comes later from
// the event loop; nothing more is read until then.
enum class ConnectionState { Reading, Writing, Closing, WebSocket, Waiting };

// The rest of a response body still to send from a file. Either an ifstream drained
// through the write buffer (the old path), or, since fix-list item 21 (1f), an open fd sent
// with sendfile from `offset` (see FileStream.h).
struct StreamSource {
    std::ifstream file;
    UniqueFd fileFd;
    off_t offset = 0;
    bool usePread = false;  // sendfile refused for this response; read into the buffer
    size_t remaining = 0;

    bool active() const { return (file.is_open() || fileFd) && remaining > 0; }
    void close() {
        file.close();
        fileFd.reset();
        offset = 0;
        usePread = false;
        remaining = 0;
    }
};

struct Connection {
    UniqueFd fd;  // owns the socket fd; closed on destruction
    std::string clientIp;
    // Audit S-03: accepted on games_listen_port (the games origin). Such a connection is
    // served /games/* only; the main listener then serves no /games/* at all.
    bool gamesListener = false;
    ConnectionState state = ConnectionState::Reading;

    static constexpr size_t READ_BUFFER_SIZE = 8192;
    static constexpr size_t MAX_WRITE_BUFFER = 16 * 1024 * 1024;  // 16 MB
    std::array<char, READ_BUFFER_SIZE> readBuffer;
    // readBuffer[0, readPos) = bytes not yet fed to the parser. Survives reset(): after a
    // response it may already hold the next pipelined request (fix-list item 29).
    size_t readPos = 0;

    std::vector<char> writeBuffer;
    size_t writePos = 0;

    std::chrono::steady_clock::time_point lastActivity;
    bool keepAlive = true;
    // Fix list 31: this request's `Expect: 100-continue` was answered (100 or a final error).
    bool continueAnswered = false;

    HttpParser parser;
    StreamSource streamSource;
    std::unique_ptr<WebSocketState> wsState;
    // Unique per accepted connection (fd numbers are reused); see ReplyHandle.
    uint64_t id = 0;
    // The parked request's context while state == Waiting.
    std::unique_ptr<HeldRequest> held;

    explicit Connection(int clientFd);
    ~Connection();

    int fdRaw() const { return fd.get(); }

    Connection(Connection&&) noexcept;
    Connection& operator=(Connection&&) noexcept;
    void reset();
    void touch();
    size_t freeReadSpace() const;
    size_t freeWriteSpace() const;
    bool writeComplete() const;
    bool appendWrite(const char* data, size_t len);
    bool appendWrite(const std::string& data);
};

} // namespace forge
