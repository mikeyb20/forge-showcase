// libFuzzer harness for the WebSocket frame reader in core/WebSocket.cpp
// (WebSocketFrameParser), L6 security audit.
#include "core/WebSocket.h"

#include <cstddef>
#include <cstdint>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    if (size == 0) return 0;
    const size_t chunk = static_cast<size_t>(data[0] % 16) + 1;
    const char* bytes = reinterpret_cast<const char*>(data) + 1;
    const size_t len = size - 1;

    forge::WebSocketFrameParser p;
    // Deliver the input in reads of `chunk` bytes, each handled exactly like
    // WebSocketManager::onData handles one socket read.
    for (size_t base = 0; base < len; base += chunk) {
        const char* d = bytes + base;
        const size_t dlen = (len - base) < chunk ? (len - base) : chunk;
        size_t offset = 0;
        while (offset < dlen) {
            size_t consumed = p.feed(d + offset, dlen - offset);
            offset += consumed;
            if (p.isError()) return 0;
            if (p.isComplete()) {
                (void)p.payload().size();
                p.reset();
            }
            if (consumed == 0) break;
        }
    }
    return 0;
}
