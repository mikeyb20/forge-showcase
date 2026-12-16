#include "FileStream.h"

#include "Connection.h"
#include "../util/Constants.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <sys/sendfile.h>
#include <unistd.h>

namespace forge {

namespace {
// One sendfile call sends at most this much; the caller loops until the socket is full.
constexpr size_t kSendfileMax = 1024 * 1024;
}

FileSendStep sendFileChunk(int sock, StreamSource& src, std::vector<char>& writeBuffer) {
    if (!src.usePread) {
        size_t want = std::min(src.remaining, kSendfileMax);
        ssize_t n = ::sendfile(sock, src.fileFd.get(), &src.offset, want);
        if (n > 0) {
            src.remaining -= static_cast<size_t>(n);
            if (src.remaining == 0) src.close();
            return FileSendStep::Sent;
        }
        if (n == 0) {
            Logger::warn("http", "File ended before its Content-Length",
                         {{"missing_bytes", src.remaining}});
            src.close();
            return FileSendStep::Error;
        }
        if (errno == EAGAIN) return FileSendStep::WouldBlock;
        if (errno == EINTR) return FileSendStep::Sent;  // nothing sent; the caller loops
        if (errno != EINVAL && errno != ENOSYS) {
            Logger::debug("http", "sendfile() failed", {{"errno", errno}, {"error", strerror(errno)}});
            return FileSendStep::Error;
        }
        Logger::info("http", "sendfile not supported here; reading the file instead",
                     {{"errno", errno}});
        src.usePread = true;
    }

    size_t want = std::min(src.remaining, constants::FILE_CHUNK_SIZE);
    writeBuffer.resize(want);
    ssize_t n;
    do {
        n = ::pread(src.fileFd.get(), writeBuffer.data(), want, src.offset);
    } while (n < 0 && errno == EINTR);
    if (n <= 0) {
        writeBuffer.clear();
        Logger::warn("http", "File read failed or ended before its Content-Length",
                     {{"missing_bytes", src.remaining}});
        src.close();
        return FileSendStep::Error;
    }
    writeBuffer.resize(static_cast<size_t>(n));
    src.offset += n;
    src.remaining -= static_cast<size_t>(n);
    if (src.remaining == 0) src.close();
    return FileSendStep::Sent;
}

}  // namespace forge
