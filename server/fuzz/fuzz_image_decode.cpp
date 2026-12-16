// libFuzzer harness for image decoding (audit S-07): every step forge-server and
// forge-image-helper take on an uploaded image. ImageUtil::detectMimeType and parseExif
// run in forge-server; ImageDecode (stb_image probe, decode, resize, orientation,
// re-encode) runs in forge-image-helper.
// Seeds: server/fuzz/seeds/image (JPEG with EXIF, progressive JPEG, PNG gray/alpha, GIF, BMP,
// TGA, PPM). Runner: scripts/security/fuzz.sh.
#include "util/ImageDecode.h"
#include "util/ImageUtil.h"

#include <cstddef>
#include <cstdint>

namespace {
// Declared sizes above this are probed but not decoded here: a 100 MP decode takes
// seconds and would stall the fuzzer. The 100 MP refusal itself has a unit test.
constexpr int64_t kFuzzMaxPixels = 4'000'000;
} // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    (void)forge::ImageUtil::detectMimeType(data, size);
    forge::ExifInfo exif = forge::ImageUtil::parseExif(data, size);
    (void)exif.takenAt.size();

    int w = 0, h = 0;
    if (!forge::ImageDecode::probeDimensions(data, size, w, h)) return 0;
    if (static_cast<int64_t>(w) * h > kFuzzMaxPixels) return 0;

    // Parameters from the length so the seeds stay plain image files: orientation 1..8
    // and the thumbnail sizes forge uses (256 thumbnails/avatars, 512 covers) plus a tiny one.
    const int orientation = static_cast<int>(size % 8) + 1;
    static constexpr int kDims[] = {256, 512, 7};
    const int maxDim = kDims[(size / 8) % 3];
    auto img = forge::ImageDecode::resize(data, size, maxDim, orientation);
    if (!img.data.empty() && (img.width < 1 || img.height < 1 || img.width > maxDim ||
                              img.height > maxDim)) {
        __builtin_trap();  // thumbnail outside the box the server asked for
    }
    return 0;
}
