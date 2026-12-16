#pragma once

#include "ImageUtil.h"

#include <cstddef>

namespace forge {

// stb_image decoding, in the calling process. Untrusted bytes go through it only inside
// forge-image-helper (src/image_helper.cpp); forge-server doesn't link it and asks the
// helper through ImageHelper instead (audit S-07). Fuzzed by server/fuzz/fuzz_image_decode.
class ImageDecode {
public:
    // Resize image to fit within maxDim x maxDim, preserving aspect ratio.
    // Returns empty result on failure. No upscaling. If `orientation` (1..8) is not
    // 1, the resized pixels are transformed so the thumbnail displays upright.
    // Images over 100 megapixels are refused before decoding (audit S-6).
    static ResizedImage resize(const unsigned char* data, size_t length, int maxDim = 256,
                               int orientation = 1);

    // Original pixel dimensions via stbi_info (no full decode). false on failure.
    static bool probeDimensions(const unsigned char* data, size_t length, int& width, int& height);

private:
    ImageDecode() = delete;
};

} // namespace forge
