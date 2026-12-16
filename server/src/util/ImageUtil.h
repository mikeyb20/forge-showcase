#pragma once

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

struct ResizedImage {
    std::vector<unsigned char> data;  // Encoded JPEG or PNG bytes
    int width = 0;
    int height = 0;
    std::string mimeType;
};

// Hand-parsed EXIF capture data (JPEG only). All fields best-effort; defaults on
// non-JPEG / no-EXIF / malformed input. See ImageUtil::parseExif.
struct ExifInfo {
    int orientation = 1;     // 1..8; 1 = normal (see TIFF/EXIF Orientation tag)
    std::string takenAt;     // normalized "YYYY-MM-DD HH:MM:SS" or "" (DateTimeOriginal)
    std::string cameraMake;  // "" if absent
    std::string cameraModel; // "" if absent
};

// Byte-level checks that never decode pixels. Decoding is ImageDecode (in
// forge-image-helper only) and, from the server, ImageHelper (audit S-07).
class ImageUtil {
public:
    // Detect MIME type from magic bytes
    static std::string detectMimeType(const unsigned char* data, size_t length);

    // Parse JPEG APP1/Exif. Returns defaults for non-JPEG / no-EXIF / malformed input.
    // Never throws; every read is bounds-checked against the buffer.
    static ExifInfo parseExif(const unsigned char* data, size_t length);

private:
    ImageUtil() = delete;
};

} // namespace forge
