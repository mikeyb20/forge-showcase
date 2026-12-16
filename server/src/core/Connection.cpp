#include "Connection.h"
#include "Middleware.h"
#include "WebSocket.h"

namespace forge {

Connection::Connection(int clientFd)
    : fd(clientFd)
    , lastActivity(std::chrono::steady_clock::now()) {}

Connection::~Connection() = default;
Connection::Connection(Connection&&) noexcept = default;
Connection& Connection::operator=(Connection&&) noexcept = default;

void Connection::reset() {
    if (state == ConnectionState::WebSocket) return;  // WS connections don't cycle through reset
    parser.reset();
    continueAnswered = false;
    // readPos stays: readBuffer[0, readPos) is the start of the next pipelined request.
    writeBuffer.clear();
    writePos = 0;
    streamSource.close();
    held.reset();
    state = ConnectionState::Reading;
}

void Connection::touch() {
    lastActivity = std::chrono::steady_clock::now();
}

size_t Connection::freeReadSpace() const {
    return READ_BUFFER_SIZE - readPos;
}

size_t Connection::freeWriteSpace() const {
    return writeBuffer.size() - writePos;
}

bool Connection::writeComplete() const {
    return writePos >= writeBuffer.size();
}

bool Connection::appendWrite(const char* data, size_t len) {
    if (writeBuffer.size() + len > MAX_WRITE_BUFFER) {
        return false;
    }
    writeBuffer.insert(writeBuffer.end(), data, data + len);
    return true;
}

bool Connection::appendWrite(const std::string& data) {
    return appendWrite(data.data(), data.size());
}

} // namespace forge
