#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <string>
#include <vector>

#include "util/ImageDecode.h"
#include "util/ImageHelper.h"
#include "util/ImageUtil.h"
#include "util/Process.h"

#include <csignal>
#include <filesystem>
#include <fstream>

#include <unistd.h>

using forge::ImageDecode;
using forge::ImageHelper;
using forge::ImageUtil;

// ─── EXIF / dimension test fixtures ──────────────────────────
namespace {

void appendU16(std::vector<uint8_t>& v, uint16_t val, bool little) {
    uint8_t lo = static_cast<uint8_t>(val & 0xFF);
    uint8_t hi = static_cast<uint8_t>((val >> 8) & 0xFF);
    if (little) { v.push_back(lo); v.push_back(hi); }
    else { v.push_back(hi); v.push_back(lo); }
}

void appendU32(std::vector<uint8_t>& v, uint32_t val, bool little) {
    uint8_t b0 = static_cast<uint8_t>(val & 0xFF);
    uint8_t b1 = static_cast<uint8_t>((val >> 8) & 0xFF);
    uint8_t b2 = static_cast<uint8_t>((val >> 16) & 0xFF);
    uint8_t b3 = static_cast<uint8_t>((val >> 24) & 0xFF);
    if (little) { v.push_back(b0); v.push_back(b1); v.push_back(b2); v.push_back(b3); }
    else { v.push_back(b3); v.push_back(b2); v.push_back(b1); v.push_back(b0); }
}

// Build a JPEG (SOI + APP1/Exif + EOI) carrying an IFD0 with Orientation, Make,
// Model + an ExifIFD with DateTimeOriginal. Layout has fixed offsets (see plan).
std::vector<uint8_t> buildExifJpeg(bool little, uint16_t orientation,
                                   const std::string& make, const std::string& model,
                                   const std::string& dateTime) {
    // Heap layout (offsets are relative to the TIFF base):
    //   IFD0 at 8 (count=4 → 2 + 4*12 + 4 = 54 bytes) → ends at 62
    //   ExifIFD at 62 (count=1 → 2 + 12 + 4 = 18 bytes) → ends at 80
    //   strings heap at 80: make, model, date
    const uint32_t exifIfdOff = 62;
    const uint32_t heap = 80;
    const uint32_t makeOff = heap;
    const uint32_t modelOff = makeOff + static_cast<uint32_t>(make.size() + 1);
    const uint32_t dateOff = modelOff + static_cast<uint32_t>(model.size() + 1);

    std::vector<uint8_t> t;
    // TIFF header
    if (little) { t.push_back('I'); t.push_back('I'); } else { t.push_back('M'); t.push_back('M'); }
    appendU16(t, 0x002A, little);
    appendU32(t, 8, little);                 // IFD0 offset

    // IFD0
    appendU16(t, 4, little);                  // 4 entries
    // Orientation (SHORT, inline)
    appendU16(t, 0x0112, little); appendU16(t, 3, little); appendU32(t, 1, little);
    appendU16(t, orientation, little); appendU16(t, 0, little);
    // Make (ASCII)
    appendU16(t, 0x010F, little); appendU16(t, 2, little);
    appendU32(t, static_cast<uint32_t>(make.size() + 1), little); appendU32(t, makeOff, little);
    // Model (ASCII)
    appendU16(t, 0x0110, little); appendU16(t, 2, little);
    appendU32(t, static_cast<uint32_t>(model.size() + 1), little); appendU32(t, modelOff, little);
    // ExifIFD pointer (LONG)
    appendU16(t, 0x8769, little); appendU16(t, 4, little); appendU32(t, 1, little);
    appendU32(t, exifIfdOff, little);
    appendU32(t, 0, little);                   // next IFD = 0

    // ExifIFD
    appendU16(t, 1, little);                   // 1 entry
    appendU16(t, 0x9003, little); appendU16(t, 2, little);
    appendU32(t, static_cast<uint32_t>(dateTime.size() + 1), little); appendU32(t, dateOff, little);
    appendU32(t, 0, little);                   // next IFD = 0

    // String heap
    for (char c : make) t.push_back(static_cast<uint8_t>(c));
    t.push_back(0);
    for (char c : model) t.push_back(static_cast<uint8_t>(c));
    t.push_back(0);
    for (char c : dateTime) t.push_back(static_cast<uint8_t>(c));
    t.push_back(0);

    // Wrap TIFF in a JPEG APP1 segment.
    std::vector<uint8_t> j = {0xFF, 0xD8, 0xFF, 0xE1};
    uint32_t segLen = 2 + 6 + static_cast<uint32_t>(t.size());   // length field + "Exif\0\0" + TIFF
    j.push_back((segLen >> 8) & 0xFF); j.push_back(segLen & 0xFF);
    const char* exif = "Exif\0\0";
    for (int i = 0; i < 6; ++i) j.push_back(static_cast<uint8_t>(exif[i]));
    j.insert(j.end(), t.begin(), t.end());
    j.push_back(0xFF); j.push_back(0xD9);       // EOI
    return j;
}

// A w×h 24-bit uncompressed BMP (decodable by stb_image); w*3 must be a multiple of 4.
std::vector<uint8_t> makeBmp(uint32_t w, uint32_t h) {
    std::vector<uint8_t> b;
    const uint32_t pixOff = 54, dib = 40, imgSize = w * h * 3, fileSize = pixOff + imgSize;
    b.push_back('B'); b.push_back('M');
    appendU32(b, fileSize, true);
    appendU32(b, 0, true);
    appendU32(b, pixOff, true);
    appendU32(b, dib, true);
    appendU32(b, w, true);
    appendU32(b, h, true);
    appendU16(b, 1, true);    // planes
    appendU16(b, 24, true);   // bpp
    appendU32(b, 0, true);    // compression
    appendU32(b, imgSize, true);
    appendU32(b, 0, true); appendU32(b, 0, true); appendU32(b, 0, true); appendU32(b, 0, true);
    for (uint32_t i = 0; i < imgSize; ++i) b.push_back(static_cast<uint8_t>(i * 7));  // BGR pixels
    return b;
}

// A 4×2 BMP for dimension/orientation tests.
std::vector<uint8_t> makeBmp4x2() { return makeBmp(4, 2); }

// A PNG whose header claims w×h; the pixel data is never reached (size refused first).
std::vector<uint8_t> pngHeaderOnly(uint32_t w, uint32_t h) {
    std::vector<uint8_t> p = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    appendU32(p, 13, false);
    for (char c : std::string("IHDR")) p.push_back(static_cast<uint8_t>(c));
    appendU32(p, w, false);
    appendU32(p, h, false);
    p.push_back(8); p.push_back(6); p.push_back(0); p.push_back(0); p.push_back(0);  // RGBA8
    appendU32(p, 0, false);  // CRC (stb_image doesn't check it)
    return p;
}

// A stand-in helper program; removed with its folder when the guard goes.
struct FakeHelper {
    std::filesystem::path dir;
    explicit FakeHelper(const std::string& script) {
        dir = std::filesystem::temp_directory_path() /
              ("forge-s07-" + std::to_string(::getpid()) + "-" + std::to_string(++counter()));
        std::filesystem::create_directories(dir);
        auto path = dir / "fake-helper";
        { std::ofstream f(path); f << "#!/bin/sh\n" << script << "\n"; }
        std::filesystem::permissions(path, std::filesystem::perms::owner_all);
        ImageHelper::setPath(path.string());
    }
    ~FakeHelper() {
        ImageHelper::setPath("");  // back to forge-image-helper beside the test binary
        std::error_code ec;
        std::filesystem::remove_all(dir, ec);
    }
    static int& counter() { static int n = 0; return n; }
};

} // namespace

// ─── EXIF parsing ────────────────────────────────────────────

TEST_CASE("ImageUtil: parseExif on non-JPEG returns defaults", "[image]") {
    unsigned char png[] = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
    auto info = ImageUtil::parseExif(png, sizeof(png));
    REQUIRE(info.orientation == 1);
    REQUIRE(info.takenAt.empty());
    REQUIRE(info.cameraMake.empty());
}

TEST_CASE("ImageUtil: parseExif on JPEG without APP1 returns defaults", "[image]") {
    unsigned char jpeg[] = {0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9};  // SOI, SOS, EOI
    auto info = ImageUtil::parseExif(jpeg, sizeof(jpeg));
    REQUIRE(info.orientation == 1);
    REQUIRE(info.cameraModel.empty());
}

TEST_CASE("ImageUtil: parseExif reads orientation (little-endian)", "[image]") {
    auto data = buildExifJpeg(true, 6, "Canon", "EOS", "2024:06:01 12:30:45");
    auto info = ImageUtil::parseExif(data.data(), data.size());
    REQUIRE(info.orientation == 6);
}

TEST_CASE("ImageUtil: parseExif reads orientation (big-endian)", "[image]") {
    auto data = buildExifJpeg(false, 8, "Nikon", "D750", "2023:01:02 03:04:05");
    auto info = ImageUtil::parseExif(data.data(), data.size());
    REQUIRE(info.orientation == 8);
}

TEST_CASE("ImageUtil: parseExif reads make/model/normalized date", "[image]") {
    auto data = buildExifJpeg(true, 1, "Canon", "EOS 5D", "2024:06:01 12:30:45");
    auto info = ImageUtil::parseExif(data.data(), data.size());
    CHECK(info.cameraMake == "Canon");
    CHECK(info.cameraModel == "EOS 5D");
    CHECK(info.takenAt == "2024-06-01 12:30:45");
}

TEST_CASE("ImageUtil: parseExif on truncated APP1 does not crash", "[image]") {
    // APP1 marker claims a segment length far beyond the buffer.
    unsigned char data[] = {0xFF, 0xD8, 0xFF, 0xE1, 0x7F, 0xFF, 'E', 'x'};
    auto info = ImageUtil::parseExif(data, sizeof(data));
    REQUIRE(info.orientation == 1);  // segment rejected, defaults returned
}

// ─── Dimensions + oriented resize ────────────────────────────

TEST_CASE("ImageUtil: probeDimensions reads BMP size", "[image]") {
    auto bmp = makeBmp4x2();
    int w = 0, h = 0;
    REQUIRE(ImageDecode::probeDimensions(bmp.data(), bmp.size(), w, h));
    CHECK(w == 4);
    CHECK(h == 2);
}

TEST_CASE("ImageUtil: resize orientation 6 swaps dimensions", "[image]") {
    auto bmp = makeBmp4x2();
    auto normal = ImageDecode::resize(bmp.data(), bmp.size(), 256, 1);
    auto rotated = ImageDecode::resize(bmp.data(), bmp.size(), 256, 6);
    REQUIRE_FALSE(normal.data.empty());
    REQUIRE_FALSE(rotated.data.empty());
    CHECK(normal.width == 4);
    CHECK(normal.height == 2);
    CHECK(rotated.width == 2);   // axes swapped for orientation 6
    CHECK(rotated.height == 4);
}

// ─── MIME type detection ────────────────────────────────────

TEST_CASE("ImageUtil: detect JPEG from magic bytes", "[image]") {
    unsigned char data[] = {0xFF, 0xD8, 0xFF, 0xE0, 0x00};
    REQUIRE(ImageUtil::detectMimeType(data, sizeof(data)) == "image/jpeg");
}

TEST_CASE("ImageUtil: detect PNG from magic bytes", "[image]") {
    unsigned char data[] = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A};
    REQUIRE(ImageUtil::detectMimeType(data, sizeof(data)) == "image/png");
}

TEST_CASE("ImageUtil: detect GIF from magic bytes", "[image]") {
    unsigned char data[] = {'G', 'I', 'F', '8', '9', 'a'};
    REQUIRE(ImageUtil::detectMimeType(data, sizeof(data)) == "image/gif");
}

TEST_CASE("ImageUtil: unknown data returns empty", "[image]") {
    unsigned char data[] = {0x00, 0x01, 0x02, 0x03};
    REQUIRE(ImageUtil::detectMimeType(data, sizeof(data)).empty());
}

TEST_CASE("ImageUtil: too short data returns empty", "[image]") {
    unsigned char data[] = {0xFF, 0xD8};
    REQUIRE(ImageUtil::detectMimeType(data, sizeof(data)).empty());
}

// ─── Resize tests ───────────────────────────────────────────

TEST_CASE("ImageUtil: invalid data returns empty result", "[image]") {
    unsigned char garbage[] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05};
    auto result = ImageDecode::resize(garbage, sizeof(garbage));
    REQUIRE(result.data.empty());
    REQUIRE(result.width == 0);
    REQUIRE(result.height == 0);
}

TEST_CASE("ImageUtil: null data returns empty result", "[image]") {
    auto result = ImageDecode::resize(nullptr, 0);
    REQUIRE(result.data.empty());
}

TEST_CASE("ImageUtil: zero maxDim returns empty result", "[image]") {
    unsigned char data[] = {0xFF, 0xD8, 0xFF};
    auto result = ImageDecode::resize(data, sizeof(data), 0);
    REQUIRE(result.data.empty());
}

// ─── forge-image-helper (audit S-07) ────────────────────────

TEST_CASE("Images: a decoder crash fails one thumbnail, not the server (S-07)", "[image_util]") {
    auto bmp = makeBmp4x2();
    {
        FakeHelper crash("kill -SEGV $$");  // what a decoder bug looks like from outside
        auto t = ImageHelper::thumbnail(bmp.data(), bmp.size(), 256);
        CHECK(t.image.data.empty());
    }
    {
        FakeHelper garbage("cat >/dev/null; echo 'FORGE-IMG 1 9999 1 image/png 1 1 5'; echo hello");
        CHECK(ImageHelper::thumbnail(bmp.data(), bmp.size(), 256).image.data.empty());
    }
    // Still here, and the next image gets its thumbnail from the real helper.
    auto t = ImageHelper::thumbnail(bmp.data(), bmp.size(), 256);
    REQUIRE_FALSE(t.image.data.empty());
    CHECK(t.image.width == 4);
    CHECK(t.image.height == 2);
}

TEST_CASE("Images: the helper's thumbnail is the in-process one, byte for byte (S-07)",
          "[image_util]") {
    auto bmp = makeBmp(64, 40);
    for (int orientation : {1, 6, 8}) {
        auto local = ImageDecode::resize(bmp.data(), bmp.size(), 32, orientation);
        auto viaHelper = ImageHelper::thumbnail(bmp.data(), bmp.size(), 32, orientation);
        REQUIRE_FALSE(viaHelper.image.data.empty());
        CHECK(viaHelper.image.data == local.data);
        CHECK(viaHelper.image.width == local.width);
        CHECK(viaHelper.image.height == local.height);
        CHECK(viaHelper.image.mimeType == local.mimeType);
        CHECK(viaHelper.originalWidth == 64);  // orientation doesn't change the stored size
        CHECK(viaHelper.originalHeight == 40);
    }
    // EXIF orientation 6 makes a landscape picture a portrait thumbnail.
    auto rotated = ImageHelper::thumbnail(bmp.data(), bmp.size(), 256, 6);
    CHECK(rotated.image.width == 40);
    CHECK(rotated.image.height == 64);
}

TEST_CASE("Images: partial JPEG still thumbnails, a huge PNG is refused (S-07)", "[image_util]") {
    auto bmp = makeBmp(128, 96);
    auto jpeg = ImageDecode::resize(bmp.data(), bmp.size(), 256);  // no alpha: JPEG out
    REQUIRE(jpeg.mimeType == "image/jpeg");
    std::vector<unsigned char> half(jpeg.data.begin(),
                                    jpeg.data.begin() + static_cast<long>(jpeg.data.size() / 2));
    auto local = ImageDecode::resize(half.data(), half.size(), 256);
    auto viaHelper = ImageHelper::thumbnail(half.data(), half.size(), 256);
    CHECK(viaHelper.image.data.empty() == local.data.empty());
    CHECK(viaHelper.image.data == local.data);

    auto huge = pngHeaderOnly(12000, 12000);  // 144 MP: over the 100 MP limit
    CHECK(ImageHelper::thumbnail(huge.data(), huge.size(), 256).image.data.empty());
    unsigned char junk[] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05};
    CHECK(ImageHelper::thumbnail(junk, sizeof(junk), 256).image.data.empty());
}

TEST_CASE("Images: the helper gets no environment and locks its own limits (S-07)",
          "[image_util]") {
    ::setenv("FORGE_JWT_SECRET", "test-secret-must-not-leak", 1);
    forge::process::RunOptions opts;
    opts.emptyEnv = true;
    auto env = forge::process::run({"/usr/bin/env"}, std::chrono::seconds(10), opts);
    ::unsetenv("FORGE_JWT_SECRET");
    REQUIRE(env.ok());
    CHECK(env.out.empty());

    auto r = forge::process::run({ImageHelper::path(), "limits"}, std::chrono::seconds(10), opts);
    REQUIRE(r.ok());
    CHECK(r.out.find("open_files=3/3\n") != std::string::npos);  // no new files or sockets
    CHECK(r.out.find("processes=0/0\n") != std::string::npos);
    CHECK(r.out.find("file_bytes=0/0\n") != std::string::npos);
    CHECK(r.out.find("cpu_seconds=30/30\n") != std::string::npos);
    CHECK(r.out.find("no_new_privs=1") != std::string::npos);
}
