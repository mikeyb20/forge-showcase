// libFuzzer harness for util/MultipartStream (L6 security audit).
// First input byte picks the chunk size so boundary-split cases are covered.
#include "util/MultipartStream.h"

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <string>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    if (size < 2) return 0;
    const size_t chunk = static_cast<size_t>(data[0] % 64) + 1;
    const char* bytes = reinterpret_cast<const char*>(data) + 1;
    const size_t len = size - 1;

    forge::MultipartStream ms("XyZboundary", "/tmp/forge-fuzz-spool");
    bool ok = true;
    for (size_t off = 0; off < len && ok; off += chunk) {
        size_t n = (len - off) < chunk ? (len - off) : chunk;
        ok = ms.feed(bytes + off, n);
    }
    if (ok && ms.finish()) {
        auto up = ms.take();
        if (up && up->hasFile()) std::remove(up->takeTempPath().c_str());
    }
    return 0;
}
