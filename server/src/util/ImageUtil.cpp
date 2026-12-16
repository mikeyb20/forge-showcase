#include "ImageUtil.h"

#include <algorithm>
#include <cstdint>
#include <cstring>

namespace forge {

namespace {

// ─── EXIF (TIFF) reader helpers — every read bounds-checked ──
struct Tiff {
    const unsigned char* p;
    size_t len;
    bool little;
};

uint16_t rd16(const Tiff& t, size_t off) {
    if (off + 2 > t.len) return 0;
    return t.little ? static_cast<uint16_t>(t.p[off] | (t.p[off + 1] << 8))
                    : static_cast<uint16_t>((t.p[off] << 8) | t.p[off + 1]);
}

uint32_t rd32(const Tiff& t, size_t off) {
    if (off + 4 > t.len) return 0;
    if (t.little)
        return t.p[off] | (static_cast<uint32_t>(t.p[off + 1]) << 8) |
               (static_cast<uint32_t>(t.p[off + 2]) << 16) |
               (static_cast<uint32_t>(t.p[off + 3]) << 24);
    return (static_cast<uint32_t>(t.p[off]) << 24) | (static_cast<uint32_t>(t.p[off + 1]) << 16) |
           (static_cast<uint32_t>(t.p[off + 2]) << 8) | t.p[off + 3];
}

// ASCII tag value: inline when n<=4, else at the offset stored at valOff.
std::string readAscii(const Tiff& t, size_t valOff, uint32_t n) {
    if (n == 0) return "";
    size_t src = (n <= 4) ? valOff : rd32(t, valOff);
    if (src >= t.len) return "";
    size_t cap = std::min(static_cast<size_t>(n), t.len - src);
    std::string s;
    for (size_t i = 0; i < cap; ++i) {
        char c = static_cast<char>(t.p[src + i]);
        if (c == '\0') break;
        s.push_back(c);
    }
    while (!s.empty() && s.back() == ' ') s.pop_back();
    return s;
}

// "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"; "" if too short.
std::string normalizeExifDate(const std::string& s) {
    if (s.size() < 19) return "";
    std::string out = s.substr(0, 19);
    if (out[4] == ':') out[4] = '-';
    if (out[7] == ':') out[7] = '-';
    return out;
}

void handleIfd0Tag(const Tiff& t, size_t entry, ExifInfo& out, uint32_t* exifPtrOut) {
    uint16_t tag = rd16(t, entry);
    uint32_t n = rd32(t, entry + 4);
    size_t valOff = entry + 8;
    if (tag == 0x0112) {
        uint16_t v = rd16(t, valOff);
        if (v >= 1 && v <= 8) out.orientation = static_cast<int>(v);
    } else if (tag == 0x010F) {
        out.cameraMake = readAscii(t, valOff, n);
    } else if (tag == 0x0110) {
        out.cameraModel = readAscii(t, valOff, n);
    } else if (tag == 0x8769 && exifPtrOut) {
        *exifPtrOut = rd32(t, valOff);
    }
}

void handleExifTag(const Tiff& t, size_t entry, ExifInfo& out) {
    uint16_t tag = rd16(t, entry);
    uint32_t n = rd32(t, entry + 4);
    if (tag == 0x9003) out.takenAt = normalizeExifDate(readAscii(t, entry + 8, n));
}

void parseIfd(const Tiff& t, size_t ifdOff, ExifInfo& out, uint32_t* exifPtrOut, bool isExifIfd) {
    if (ifdOff + 2 > t.len) return;
    uint16_t count = rd16(t, ifdOff);
    size_t entry = ifdOff + 2;
    for (uint16_t i = 0; i < count; ++i, entry += 12) {
        if (entry + 12 > t.len) break;
        if (isExifIfd) handleExifTag(t, entry, out);
        else handleIfd0Tag(t, entry, out, exifPtrOut);
    }
}

void parseTiff(const unsigned char* tp, size_t tlen, ExifInfo& out) {
    if (tlen < 8) return;
    bool little;
    if (tp[0] == 'I' && tp[1] == 'I') little = true;
    else if (tp[0] == 'M' && tp[1] == 'M') little = false;
    else return;
    Tiff t{tp, tlen, little};
    if (rd16(t, 2) != 0x002A) return;
    uint32_t exifIfd = 0;
    parseIfd(t, rd32(t, 4), out, &exifIfd, false);
    if (exifIfd != 0) parseIfd(t, exifIfd, out, nullptr, true);
}

void tryParseExifSegment(const unsigned char* seg, size_t segDataLen, ExifInfo& out) {
    if (segDataLen >= 6 && std::memcmp(seg, "Exif\0\0", 6) == 0) {
        parseTiff(seg + 6, segDataLen - 6, out);
    }
}

bool isJpegSoi(const unsigned char* data, size_t length) {
    if (!data || length < 4) return false;
    return data[0] == 0xFF && data[1] == 0xD8;
}

} // namespace

std::string ImageUtil::detectMimeType(const unsigned char* data, size_t length) {
    if (length < 4) return "";

    // PNG: 89 50 4E 47
    if (data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47)
        return "image/png";

    // JPEG: FF D8 FF
    if (data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF)
        return "image/jpeg";

    // GIF: GIF8
    if (data[0] == 'G' && data[1] == 'I' && data[2] == 'F' && data[3] == '8')
        return "image/gif";

    // WebP: RIFF....WEBP
    if (length >= 12 && data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F'
        && data[8] == 'W' && data[9] == 'E' && data[10] == 'B' && data[11] == 'P')
        return "image/webp";

    return "";
}

ExifInfo ImageUtil::parseExif(const unsigned char* data, size_t length) {
    ExifInfo out;
    if (!isJpegSoi(data, length)) return out;

    size_t pos = 2;
    while (pos + 4 <= length) {
        if (data[pos] != 0xFF) break;
        unsigned char marker = data[pos + 1];
        if (marker == 0xDA || marker == 0xD9) break;  // SOS / EOI: no more metadata
        size_t segLen = (static_cast<size_t>(data[pos + 2]) << 8) | data[pos + 3];
        if (segLen < 2 || pos + 2 + segLen > length) break;
        if (marker == 0xE1) {
            tryParseExifSegment(data + pos + 4, segLen - 2, out);
            break;  // only the first APP1 carries Exif
        }
        pos += 2 + segLen;
    }
    return out;
}

} // namespace forge
