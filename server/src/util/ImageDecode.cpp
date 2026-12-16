// In-process image decoding with stb_image (audit S-07). Only forge-image-helper, the
// fuzz target and the unit tests link this file; forge-server decodes through the helper
// (util/ImageHelper.h), so a decoder bug never runs next to the database password.
#include "ImageDecode.h"

// stb_image and stb_image_resize2 implementations
#define STB_IMAGE_IMPLEMENTATION
#include "stb/stb_image.h"

#define STB_IMAGE_RESIZE_IMPLEMENTATION
#include "stb/stb_image_resize2.h"

#define STB_IMAGE_WRITE_IMPLEMENTATION
#include "stb/stb_image_write.h"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <memory>

namespace forge {


// Write callback for stb_image_write to append into a vector
static void writeCallback(void* context, void* data, int size) {
    auto* out = static_cast<std::vector<unsigned char>*>(context);
    auto* bytes = static_cast<unsigned char*>(data);
    out->insert(out->end(), bytes, bytes + size);
}

// ─── EXIF orientation transform ──────────────────────────────
namespace {

struct Pt {
    int x;
    int y;
};

// Decoded (and possibly downscaled) interleaved RGB(A) pixels + their geometry.
struct DecodedThumb {
    std::vector<unsigned char> pixels;
    int width = 0;
    int height = 0;
    int channels = 0;
};

// Orientation-corrected pixels + their (possibly axis-swapped) geometry.
struct OrientedImage {
    std::vector<unsigned char> pixels;
    int width = 0;
    int height = 0;
};

// Map a source pixel (x,y) in a w×h image to its destination coords for the given
// EXIF orientation (1..8). Orientations 5..8 swap the axes (dest is h×w).
Pt mapOriented(int o, int x, int y, int w, int h) {
    switch (o) {
        case 2: return {w - 1 - x, y};          // mirror horizontal
        case 3: return {w - 1 - x, h - 1 - y};  // rotate 180
        case 4: return {x, h - 1 - y};          // mirror vertical
        case 5: return {y, x};                  // transpose
        case 6: return {h - 1 - y, x};          // rotate 90 CW
        case 7: return {h - 1 - y, w - 1 - x};  // transverse
        case 8: return {y, w - 1 - x};          // rotate 270 CW
        default: return {x, y};                 // 1 = normal
    }
}

// Re-lay-out an interleaved pixel buffer per EXIF orientation. Axes swap for 5..8.
OrientedImage applyOrientation(const unsigned char* src, int w, int h, int ch, int orientation) {
    bool swap = (orientation >= 5 && orientation <= 8);
    OrientedImage out;
    out.width = swap ? h : w;
    out.height = swap ? w : h;
    out.pixels.resize(static_cast<size_t>(out.width) * static_cast<size_t>(out.height) *
                      static_cast<size_t>(ch));
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            Pt d = mapOriented(orientation, x, y, w, h);
            const unsigned char* s = src + (static_cast<size_t>(y) * w + x) * ch;
            unsigned char* o = out.pixels.data() + (static_cast<size_t>(d.y) * out.width + d.x) * ch;
            for (int c = 0; c < ch; ++c) o[c] = s[c];
        }
    }
    return out;
}

// Aspect-ratio fit within maxDim×maxDim, no upscaling; result clamped to ≥1.
void computeThumbDims(int w, int h, int maxDim, int& newW, int& newH) {
    newW = w;
    newH = h;
    if (w > maxDim || h > maxDim) {
        if (w >= h) {
            newW = maxDim;
            newH = static_cast<int>(static_cast<float>(h) *
                                    (static_cast<float>(maxDim) / static_cast<float>(w)));
        } else {
            newH = maxDim;
            newW = static_cast<int>(static_cast<float>(w) *
                                    (static_cast<float>(maxDim) / static_cast<float>(h)));
        }
    }
    if (newW < 1) newW = 1;
    if (newH < 1) newH = 1;
}

// Decode, validate, and downscale-to-fit. Empty .pixels on any failure.
DecodedThumb decodeAndResize(const unsigned char* data, size_t length, int maxDim) {
    DecodedThumb t;
    if (!data || length == 0 || maxDim <= 0) return t;

    int w = 0, h = 0, channels = 0;
    // Refuse decompression bombs before stb allocates w*h*channels bytes: a few-KB
    // PNG can declare 65535x65535 (about 17 GB). 100 MP still fits normal phone and
    // camera photos; anything bigger simply gets no thumbnail (audit S-6).
    constexpr int64_t kMaxDecodePixels = 100'000'000;
    if (stbi_info_from_memory(data, static_cast<int>(length), &w, &h, &channels) != 1) return t;
    if (w <= 0 || h <= 0 || static_cast<int64_t>(w) * h > kMaxDecodePixels) return t;
    auto img = std::unique_ptr<unsigned char, decltype(&stbi_image_free)>(
        stbi_load_from_memory(data, static_cast<int>(length), &w, &h, &channels, 0),
        stbi_image_free);
    if (!img) return t;
    if (channels < 1 || channels > 4) return t;

    static_assert(STBIR_1CHANNEL == 1, "stb enum layout changed");
    static_assert(STBIR_2CHANNEL == 2, "stb enum layout changed");
    static_assert(STBIR_RGB == 3, "stb enum layout changed");
    static_assert(STBIR_RGBA == 4, "stb enum layout changed");

    int newW = 0, newH = 0;
    computeThumbDims(w, h, maxDim, newW, newH);

    t.width = newW;
    t.height = newH;
    t.channels = channels;
    t.pixels.resize(static_cast<size_t>(newW) * static_cast<size_t>(newH) *
                    static_cast<size_t>(channels));
    if (newW == w && newH == h) {
        std::memcpy(t.pixels.data(), img.get(), t.pixels.size());
    } else {
        stbir_resize_uint8_linear(img.get(), w, h, 0, t.pixels.data(), newW, newH, 0,
                                   static_cast<stbir_pixel_layout>(channels));
    }
    return t;
}

// Encode interleaved pixels: PNG when alpha is present, else JPEG (quality 85).
void encodeThumb(ResizedImage& result, const unsigned char* px, int newW, int newH, int channels) {
    bool hasAlpha = (channels == 4 || channels == 2);
    if (hasAlpha) {
        stbi_write_png_to_func(writeCallback, &result.data, newW, newH, channels, px,
                               newW * channels);
        result.mimeType = "image/png";
    } else {
        stbi_write_jpg_to_func(writeCallback, &result.data, newW, newH, channels, px, 85);
        result.mimeType = "image/jpeg";
    }
}

} // namespace

ResizedImage ImageDecode::resize(const unsigned char* data, size_t length, int maxDim,
                               int orientation) {
    DecodedThumb t = decodeAndResize(data, length, maxDim);
    if (t.pixels.empty()) return {};

    int newW = t.width, newH = t.height;
    const unsigned char* outPixels = t.pixels.data();

    // Apply EXIF orientation so the thumbnail displays upright. Default 1 = no-op
    // (keeps avatar output byte-identical).
    std::vector<unsigned char> oriented;
    if (orientation >= 2 && orientation <= 8) {
        OrientedImage o = applyOrientation(outPixels, newW, newH, t.channels, orientation);
        if (!o.pixels.empty()) {
            oriented = std::move(o.pixels);
            outPixels = oriented.data();
            newW = o.width;
            newH = o.height;
        }
    }

    ResizedImage result;
    encodeThumb(result, outPixels, newW, newH, t.channels);
    if (result.data.empty()) return {};

    result.width = newW;
    result.height = newH;
    return result;
}

bool ImageDecode::probeDimensions(const unsigned char* data, size_t length, int& width, int& height) {
    if (!data || length == 0) return false;
    int w = 0, h = 0, comp = 0;
    if (stbi_info_from_memory(data, static_cast<int>(length), &w, &h, &comp) != 1) return false;
    width = w;
    height = h;
    return true;
}

} // namespace forge
