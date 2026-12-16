#pragma once

#include "Middleware.h"

#include <cstdint>
#include <string>
#include <vector>

namespace forge {

// Public download folder (config key downloads_path, e.g. /srv/forge/downloads).
// The phone APK build copies forge-<rev>.apk there. Serves, without login
// (Forge is tailnet-only):
//   GET /downloads                     simple HTML list, newest first
//   GET /downloads/forge-latest.apk    302 to the newest forge-*.apk
//   GET /downloads/<name>              the file (flat folder, no subfolders)
class DownloadsHandler {
public:
    struct Entry {
        std::string name;
        std::uintmax_t size = 0;
        std::int64_t mtime = 0;  // seconds since epoch
    };

    static constexpr const char* kLatestApk = "forge-latest.apk";

    // Plain file name only: no '/', no "..", no null byte, no leading '.'.
    static bool isSafeName(const std::string& name);
    // Regular files in dir (dotfiles skipped), newest first. Empty on error.
    static std::vector<Entry> list(const std::string& dir);
    // Newest forge-*.apk in dir, or "" when none.
    static std::string latestApk(const std::string& dir);
    static std::string renderListing(const std::vector<Entry>& entries);

    static void serveListing(RequestContext& ctx, const std::string& dir);
    static void serveFile(RequestContext& ctx, const std::string& dir, const std::string& name);
};

} // namespace forge
