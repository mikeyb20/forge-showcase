#pragma once

#include "ImageUtil.h"

#include <chrono>
#include <cstddef>
#include <string>

namespace forge {

// forge-server's only way to decode an image (audit S-07): runs forge-image-helper
// (src/image_helper.cpp) with an empty environment and a time limit, the image on its
// stdin. A decoder crash, hang or memory blow-up costs that one image its thumbnail;
// forge-server and its secrets stay out of reach.
// Blocking (starts a process): call it from a worker thread, never the event loop.
class ImageHelper {
public:
    struct Thumbnail {
        ResizedImage image;        // empty .data when the image could not be made
        int originalWidth = 0;     // 0 when unknown
        int originalHeight = 0;
    };

    // Same result as ImageDecode::resize (EXIF orientation applied, 100 MP refused).
    static Thumbnail thumbnail(const unsigned char* data, size_t length, int maxDim,
                               int orientation = 1);

    // The helper binary: forge-image-helper next to the running executable
    // (/opt/forge/bin on homebox, server/build in a checkout) unless set.
    static std::string path();
    static void setPath(const std::string& path);  // tests

    static constexpr std::chrono::seconds kTimeout{30};
    static constexpr size_t kMaxOutput = 16 * 1024 * 1024;

private:
    ImageHelper() = delete;
};

} // namespace forge
