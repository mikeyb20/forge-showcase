#include "ImageHelper.h"

#include "Logger.h"
#include "Process.h"

#include <filesystem>
#include <mutex>
#include <sstream>
#include <string_view>

#include <sys/wait.h>

namespace forge {

namespace {

std::mutex& pathMutex() {
    static std::mutex m;
    return m;
}

std::string& pathOverride() {
    static std::string p;
    return p;
}

std::string defaultPath() {
    std::error_code ec;
    auto exe = std::filesystem::read_symlink("/proc/self/exe", ec);
    if (ec) return "forge-image-helper";
    return (exe.parent_path() / "forge-image-helper").string();
}

// "FORGE-IMG 1 <w> <h> <mime> <origW> <origH> <bytes>\n<bytes>": anything else is refused.
bool parseReply(const std::string& out, int maxDim, ImageHelper::Thumbnail& t) {
    const size_t nl = out.find('\n');
    if (nl == std::string::npos || nl > 128) return false;
    std::istringstream head(out.substr(0, nl));
    std::string magic, mime;
    int version = 0, w = 0, h = 0, ow = 0, oh = 0;
    size_t bytes = 0;
    if (!(head >> magic >> version >> w >> h >> mime >> ow >> oh >> bytes)) return false;
    if (magic != "FORGE-IMG" || version != 1) return false;
    if (w < 1 || h < 1 || w > maxDim || h > maxDim || ow < 0 || oh < 0) return false;
    if (mime != "image/jpeg" && mime != "image/png") return false;
    if (bytes == 0 || out.size() - nl - 1 != bytes) return false;
    t.image.data.assign(out.begin() + static_cast<std::ptrdiff_t>(nl + 1), out.end());
    t.image.width = w;
    t.image.height = h;
    t.image.mimeType = mime;
    t.originalWidth = ow;
    t.originalHeight = oh;
    return true;
}

} // namespace

std::string ImageHelper::path() {
    std::lock_guard<std::mutex> lk(pathMutex());
    if (pathOverride().empty()) pathOverride() = defaultPath();
    return pathOverride();
}

void ImageHelper::setPath(const std::string& p) {
    std::lock_guard<std::mutex> lk(pathMutex());
    pathOverride() = p;
}

ImageHelper::Thumbnail ImageHelper::thumbnail(const unsigned char* data, size_t length, int maxDim,
                                              int orientation) {
    Thumbnail t;
    if (!data || length == 0 || maxDim <= 0) return t;
    if (orientation < 1 || orientation > 8) orientation = 1;

    process::RunOptions opts;
    opts.emptyEnv = true;
    opts.stdinData = std::string_view(reinterpret_cast<const char*>(data), length);
    opts.maxStdout = kMaxOutput;
    const std::string helper = path();
    auto r = process::run({helper, "thumb", std::to_string(maxDim), std::to_string(orientation)},
                          kTimeout, opts);
    if (r.ok()) {
        if (parseReply(r.out, maxDim, t)) return t;
        Logger::warn("image", "Image helper gave a malformed reply",
                     {{"bytes", r.out.size()}});
        return {};
    }
    if (r.spawned && !r.timedOut && r.exitCode == 1) return {};  // not a decodable image
    Logger::warn("image", "Image helper failed; no thumbnail for this image",
                 {{"helper", helper},
                  {"error", r.error.empty() ? "exit " + std::to_string(r.exitCode) : r.error},
                  {"stderr", r.err.substr(0, 300)}});
    return {};
}

} // namespace forge
