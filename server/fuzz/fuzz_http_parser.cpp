// libFuzzer harness for core/HttpParser (L6 security audit).
// Feeds the input in two splits so the incremental paths (partial lines,
// partial bodies, multipart streaming) are exercised as well as one-shot.
#include "core/HttpParser.h"

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    if (size == 0) return 0;
    const size_t split = data[0] % (size);
    const char* bytes = reinterpret_cast<const char*>(data) + 1;
    const size_t len = size - 1;
    const size_t cut = split < len ? split : len;

    forge::HttpParser parser;
    parser.setUploadSpoolDir("/tmp/forge-fuzz-spool");
    size_t off = 0;
    auto feedAll = [&](size_t end) {
        // Mimic Connection: feed until the parser stops consuming.
        while (off < end && !parser.isError() && !parser.isComplete()) {
            size_t n = parser.feed(std::span<const char>(bytes + off, end - off));
            if (n == 0) break;
            off += n;
        }
    };
    feedAll(cut);
    feedAll(len);
    if (parser.isComplete()) {
        const auto& req = parser.request();
        (void)req.contentLength();
        (void)req.isKeepAlive();
        (void)req.getHeader("host");
    }
    // Pipelining: reset and parse whatever is left.
    if (parser.isComplete() && off < len) {
        parser.reset();
        feedAll(len);
    }
    return 0;
}
