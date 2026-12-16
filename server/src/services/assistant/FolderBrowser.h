#pragma once

#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <chrono>
#include <cstddef>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace forge {

class Config;

// Folder picker for the storage map (docs/assistant.md "Folder picker", fix list 25).
//
// Admins browse folders under a fixed set of approved roots (server.conf
// storage_browse_roots, comma-separated). The roots are the security boundary: the web UI
// can't change them, every path is resolved (symlinks included) and must sit inside a root,
// and only folder names are listed (no files, no sizes, no dot-folders).
//
// A folder on a sleeping drive can take seconds to open, so the read runs through a
// Runner (a background worker). The first call for a folder returns Pending; the page asks
// again and gets the result from a short cache. With no runner the read runs inline.
class FolderBrowser {
public:
    static constexpr const char* kConfigKey = "storage_browse_roots";
    static constexpr std::size_t kPageSize = 200;
    static constexpr std::size_t kMaxRoots = 20;
    static constexpr std::size_t kMaxPath = 200;  // matches StorageMap::kMaxPath
    static constexpr std::size_t kMaxCached = 64;
    static constexpr auto kResultTtl = std::chrono::seconds(10);

    // Runs a job off the event loop (AppContext: the shared BackgroundWorker). The job
    // touches only the file system and this browser's own locked cache. Returns false when
    // the job could not be queued (queue full, stopping): browse then answers 503.
    using Runner = std::function<bool(const std::string& key, std::function<void()>)>;

    // Validated roots from server.conf. A bad entry (relative, "..", control characters,
    // "/" itself) is logged and dropped; duplicates are dropped; at most kMaxRoots.
    // Also dropped: home folders, system folders and whole drives (deniedRoot).
    static std::vector<std::string> rootsFromConfig(const Config& config);
    // True for a root that must never be browsable (lane L4): under /home, /root, /etc,
    // /proc, /sys, /dev, /boot, /run, /var, /usr and the like, or a whole drive
    // (/mnt, /mnt/<drive>, /media/<user>/<drive>), as written or as resolved.
    static bool deniedRoot(const std::string& root);

    explicit FolderBrowser(std::vector<std::string> roots, Runner runner = nullptr);

    bool enabled() const { return !roots_.empty(); }
    const std::vector<std::string>& roots() const { return roots_; }

    // One page of folders. Empty path: the roots themselves. Otherwise the sub-folders of
    // `path`, sorted by name, kPageSize per page; `cursor` is the last name of the previous
    // page. Errors: badRequest (bad path), forbidden (outside every root, or unreadable),
    // notFound (gone), serviceUnavailable (no roots configured).
    struct Outcome {
        bool pending = false;
        SvcResult<JsonValue> result = SvcResult<JsonValue>::err(ServiceError::internal("pending"));
    };
    Outcome browse(const std::string& path, const std::string& cursor);

    // The synchronous read (what the runner runs). Exposed for tests.
    // Roots are resolved on every call (a drive mounted after start still works).
    static SvcResult<JsonValue> list(const std::vector<std::string>& roots, const std::string& path,
                                     const std::string& cursor, std::size_t pageSize = kPageSize);

    // Absolute, no ".." segment, no null byte or control character, at most kMaxPath.
    static bool safePath(const std::string& path);

private:
    struct State;
    std::vector<std::string> roots_;  // as configured, e.g. /srv/library (may be a symlink)
    Runner runner_;
    std::shared_ptr<State> state_;
};

} // namespace forge
