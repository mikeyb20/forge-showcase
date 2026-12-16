#pragma once

#include <cstdint>
#include <optional>
#include <string>

namespace forge {

struct ByteRange {
    int64_t start;
    int64_t end; // inclusive
};

// Sentinel value to signal 416 response
static const int64_t RANGE_UNSATISFIABLE = -2;

// Returns nullopt if no Range header present.
// Returns ByteRange with start=RANGE_UNSATISFIABLE if range is invalid/unsatisfiable.
inline std::optional<ByteRange> parseRangeHeader(const std::string& header, int64_t fileSize) {
    if (header.empty()) return std::nullopt;

    // Must start with "bytes="
    if (header.rfind("bytes=", 0) != 0) return std::nullopt;

    std::string spec = header.substr(6);

    // Only support a single range (no multi-range)
    if (spec.find(',') != std::string::npos) return std::nullopt;

    auto dashPos = spec.find('-');
    if (dashPos == std::string::npos) return ByteRange{RANGE_UNSATISFIABLE, 0};

    std::string startStr = spec.substr(0, dashPos);
    std::string endStr = spec.substr(dashPos + 1);

    try {
        if (startStr.empty()) {
            // Suffix range: bytes=-N (last N bytes)
            if (endStr.empty()) return ByteRange{RANGE_UNSATISFIABLE, 0};
            int64_t suffix = std::stoll(endStr);
            if (suffix <= 0) return ByteRange{RANGE_UNSATISFIABLE, 0};
            if (fileSize == 0) return ByteRange{RANGE_UNSATISFIABLE, 0};
            int64_t start = fileSize - suffix;
            if (start < 0) start = 0;
            return ByteRange{start, fileSize - 1};
        }

        int64_t start = std::stoll(startStr);
        if (start >= fileSize) return ByteRange{RANGE_UNSATISFIABLE, 0};

        if (endStr.empty()) {
            // Open-ended: bytes=N-
            return ByteRange{start, fileSize - 1};
        }

        int64_t end = std::stoll(endStr);
        if (end >= fileSize) end = fileSize - 1;
        if (start > end) return ByteRange{RANGE_UNSATISFIABLE, 0};

        return ByteRange{start, end};
    } catch (...) {
        return ByteRange{RANGE_UNSATISFIABLE, 0};
    }
}

} // namespace forge
