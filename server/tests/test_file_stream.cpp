// sendfile stream path (fix-list item 21, PR 1f): FileStream.h's sendFileChunk over a real
// socket pair, byte-exact against the file, including offsets past 2 GB (sparse file).
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <csignal>
#include <cstdint>
#include <fcntl.h>
#include <filesystem>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include "core/Connection.h"
#include "core/FileStream.h"
#include "util/Constants.h"
#include "util/Logger.h"

namespace {

struct Pair {
    int a = -1, b = -1;  // a = server side (non-blocking), b = client side
    Pair() {
        int sv[2];
        REQUIRE(::socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
        a = sv[0];
        b = sv[1];
        ::fcntl(a, F_SETFL, ::fcntl(a, F_GETFL) | O_NONBLOCK);
    }
    ~Pair() {
        if (a >= 0) ::close(a);
        if (b >= 0) ::close(b);
    }
};

// Drive sendFileChunk like Server::flushConnection does (pread chunks land in `buf` and are
// written out), while a reader thread collects what arrives. Returns the last step.
forge::FileSendStep pump(int sock, forge::StreamSource& src) {
    std::vector<char> buf;
    forge::FileSendStep step = forge::FileSendStep::Sent;
    while (src.active()) {
        buf.clear();
        step = forge::sendFileChunk(sock, src, buf);
        if (step == forge::FileSendStep::Error) return step;
        if (step == forge::FileSendStep::WouldBlock) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
            continue;
        }
        size_t off = 0;
        while (off < buf.size()) {
            ssize_t n = ::send(sock, buf.data() + off, buf.size() - off, MSG_NOSIGNAL);
            if (n < 0 && errno == EAGAIN) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
                continue;
            }
            if (n < 0) return forge::FileSendStep::Error;
            off += static_cast<size_t>(n);
        }
    }
    return step;
}

std::string readAll(int fd, size_t want) {
    std::string out;
    std::vector<char> b(1 << 16);
    while (out.size() < want) {
        ssize_t n = ::read(fd, b.data(), b.size());
        if (n <= 0) break;
        out.append(b.data(), static_cast<size_t>(n));
    }
    return out;
}

std::string pattern(size_t n, unsigned mul) {
    std::string s(n, '\0');
    for (size_t i = 0; i < n; ++i) s[i] = static_cast<char>((i * mul + (i >> 9)) & 0xFF);
    return s;
}

std::string writeTemp(const std::string& name, const std::string& data) {
    std::string path = "/tmp/forge_test_filestream_" + name;
    int fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
    REQUIRE(fd >= 0);
    REQUIRE(::write(fd, data.data(), data.size()) == static_cast<ssize_t>(data.size()));
    ::close(fd);
    return path;
}

void openSource(forge::StreamSource& src, const std::string& path, off_t offset, size_t len) {
    src.fileFd.reset(::open(path.c_str(), O_RDONLY | O_CLOEXEC));
    REQUIRE(src.fileFd);
    src.offset = offset;
    src.remaining = len;
}

}  // namespace

TEST_CASE("FileStream: sendfile sends the whole file byte-exact", "[file_stream]") {
    const std::string data = pattern(3 * 1024 * 1024 + 17, 7);  // bigger than one 1 MB call
    const std::string path = writeTemp("full", data);
    for (bool usePread : {false, true}) {
        Pair p;
        forge::StreamSource src;
        openSource(src, path, 0, data.size());
        src.usePread = usePread;  // the EINVAL fallback reads through the buffer instead
        std::string got;
        std::thread reader([&] { got = readAll(p.b, data.size()); });
        CHECK(pump(p.a, src) == forge::FileSendStep::Sent);
        reader.join();
        CHECK_FALSE(src.active());
        CHECK_FALSE(src.fileFd);  // closed once done
        REQUIRE(got.size() == data.size());
        CHECK(got == data);
    }
    std::filesystem::remove(path);
}

TEST_CASE("FileStream: ranges (middle, suffix, one byte) are exact", "[file_stream]") {
    const std::string data = pattern(300 * 1024, 13);
    const std::string path = writeTemp("range", data);
    struct R { size_t start, len; };
    for (R r : {R{70 * 1024, 80 * 1024}, R{data.size() - 100000, 100000}, R{12345, 1}}) {
        for (bool usePread : {false, true}) {
            Pair p;
            forge::StreamSource src;
            openSource(src, path, static_cast<off_t>(r.start), r.len);
            src.usePread = usePread;
            std::string got;
            std::thread reader([&] { got = readAll(p.b, r.len); });
            CHECK(pump(p.a, src) == forge::FileSendStep::Sent);
            reader.join();
            CHECK(got == data.substr(r.start, r.len));
        }
    }
    std::filesystem::remove(path);
}

TEST_CASE("FileStream: offsets past 2 GB are exact (sparse file)", "[file_stream]") {
    const std::string path = "/tmp/forge_test_filestream_big";
    const off_t base = static_cast<off_t>(2) * 1024 * 1024 * 1024 + 123457;  // > 2^31
    const std::string tail = pattern(200 * 1024, 3);
    int fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
    REQUIRE(fd >= 0);
    REQUIRE(::pwrite(fd, tail.data(), tail.size(), base) == static_cast<ssize_t>(tail.size()));
    ::close(fd);
    REQUIRE(std::filesystem::file_size(path) == static_cast<uintmax_t>(base) + tail.size());

    for (bool usePread : {false, true}) {
        Pair p;
        forge::StreamSource src;
        openSource(src, path, base + 1000, tail.size() - 1000);
        src.usePread = usePread;
        std::string got;
        std::thread reader([&] { got = readAll(p.b, tail.size() - 1000); });
        CHECK(pump(p.a, src) == forge::FileSendStep::Sent);
        reader.join();
        CHECK(got == tail.substr(1000));
    }
    std::filesystem::remove(path);
}

TEST_CASE("FileStream: a file shorter than promised is an error, not a hang", "[file_stream]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    const std::string data = pattern(100 * 1024, 5);
    const std::string path = writeTemp("short", data);
    for (bool usePread : {false, true}) {
        Pair p;
        forge::StreamSource src;
        openSource(src, path, 0, data.size() + 5000);  // Content-Length says more than the file
        src.usePread = usePread;
        std::thread reader([&] { readAll(p.b, data.size()); });
        CHECK(pump(p.a, src) == forge::FileSendStep::Error);
        reader.join();
        CHECK_FALSE(src.active());
    }
    std::filesystem::remove(path);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("FileStream: the client leaving mid-send is an error", "[file_stream]") {
    std::signal(SIGPIPE, SIG_IGN);  // as the server does
    const std::string data = pattern(8 * 1024 * 1024, 11);
    const std::string path = writeTemp("gone", data);
    Pair p;
    forge::StreamSource src;
    openSource(src, path, 0, data.size());
    std::vector<char> first(4096);
    std::thread reader([&] {
        (void)::read(p.b, first.data(), first.size());
        ::close(p.b);
        p.b = -1;
    });
    auto step = pump(p.a, src);
    reader.join();
    CHECK(step == forge::FileSendStep::Error);
    std::filesystem::remove(path);
}
