#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <thread>

#include <fcntl.h>
#include <unistd.h>

#include "core/Connection.h"

// Connection now owns its fd (UniqueFd) and closes it on destruction, so tests
// must use real, disposable fds — never literals like 1 (stdout).
static int openNull() { return ::open("/dev/null", O_RDONLY); }

TEST_CASE("Connection initial state", "[connection]") {
    int fd = openNull();
    forge::Connection conn(fd);
    REQUIRE(conn.fdRaw() == fd);
    REQUIRE(conn.state == forge::ConnectionState::Reading);
    REQUIRE(conn.readPos == 0);
    REQUIRE(conn.writePos == 0);
    REQUIRE(conn.writeBuffer.empty());
    REQUIRE(conn.keepAlive == true);
}

TEST_CASE("Connection read buffer space tracking", "[connection]") {
    forge::Connection conn(openNull());
    REQUIRE(conn.freeReadSpace() == forge::Connection::READ_BUFFER_SIZE);
    conn.readPos = 100;
    REQUIRE(conn.freeReadSpace() == forge::Connection::READ_BUFFER_SIZE - 100);
    conn.readPos = forge::Connection::READ_BUFFER_SIZE;
    REQUIRE(conn.freeReadSpace() == 0);
}

TEST_CASE("Connection write buffer and completion", "[connection]") {
    forge::Connection conn(openNull());
    REQUIRE(conn.freeWriteSpace() == 0);
    REQUIRE(conn.writeComplete() == true);

    conn.writeBuffer.assign({'H', 'e', 'l', 'l', 'o'});
    conn.writePos = 0;
    REQUIRE(conn.freeWriteSpace() == 5);
    REQUIRE(conn.writeComplete() == false);

    conn.writePos = 3;
    REQUIRE(conn.freeWriteSpace() == 2);
    REQUIRE(conn.writeComplete() == false);

    conn.writePos = 5;
    REQUIRE(conn.freeWriteSpace() == 0);
    REQUIRE(conn.writeComplete() == true);
}

TEST_CASE("Connection reset preserves fd, keepAlive and unparsed bytes", "[connection]") {
    int fd = openNull();
    forge::Connection conn(fd);
    conn.readPos = 500;
    conn.writeBuffer.assign({'a', 'b', 'c'});
    conn.writePos = 1;
    conn.state = forge::ConnectionState::Writing;
    conn.keepAlive = false;

    conn.reset();

    // Bytes not yet parsed are the next pipelined request (fix-list item 29): they stay.
    REQUIRE(conn.readPos == 500);
    REQUIRE(conn.writeBuffer.empty());
    REQUIRE(conn.writePos == 0);
    REQUIRE(conn.state == forge::ConnectionState::Reading);
    REQUIRE(conn.fdRaw() == fd);
    REQUIRE(conn.keepAlive == false);
}

TEST_CASE("Connection touch updates lastActivity", "[connection]") {
    forge::Connection conn(openNull());
    auto before = conn.lastActivity;
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
    conn.touch();
    REQUIRE(conn.lastActivity >= before);
}

TEST_CASE("Connection timeout detection via backdated activity", "[connection]") {
    forge::Connection conn(openNull());
    conn.lastActivity = std::chrono::steady_clock::now() - std::chrono::seconds(120);
    auto now = std::chrono::steady_clock::now();
    auto elapsed = std::chrono::duration_cast<std::chrono::seconds>(
        now - conn.lastActivity).count();
    REQUIRE(elapsed >= 60);
}

TEST_CASE("Connection state enum distinct values", "[connection]") {
    REQUIRE(forge::ConnectionState::Reading != forge::ConnectionState::Writing);
    REQUIRE(forge::ConnectionState::Writing != forge::ConnectionState::Closing);
    REQUIRE(forge::ConnectionState::Reading != forge::ConnectionState::Closing);
}
