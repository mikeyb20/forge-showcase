#pragma once

#include <cstdint>

namespace forge {

// Big-endian 32-bit unsigned read. The caller guarantees 4 readable bytes at `p`.
inline uint32_t readBE32(const uint8_t* p) {
    return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
           (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]);
}

} // namespace forge
