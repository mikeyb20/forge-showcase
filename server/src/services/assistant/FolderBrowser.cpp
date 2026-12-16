#include "FolderBrowser.h"

#include "../../util/Config.h"
#include "../../util/Logger.h"
#include "../../util/StringUtil.h"

#include <algorithm>
#include <filesystem>
#include <map>
#include <mutex>
#include <set>
#include <system_error>

namespace forge {

namespace fs = std::filesystem;

namespace {

bool hasControl(const std::string& s) {
    return std::any_of(s.begin(), s.end(), [](char ch) {
        const auto c = static_cast<unsigned char>(ch);
        return c < 0x20 || c == 0x7F;
    });
}

// "/a/b/" -> "/a/b"; "/" stays "/".
std::string withoutTrailingSlash(std::string p) {
    while (p.size() > 1 && p.back() == '/') p.pop_back();
    return p;
}

// `path` is `base` or sits below it.
bool within(const std::string& path, const std::string& base) {
    if (path == base) return true;
    if (base == "/") return true;
    return path.size() > base.size() && path.compare(0, base.size(), base) == 0 &&
           path[base.size()] == '/';
}

// The configured root `path` falls under (the longest match), textually; -1 when none.
int textualRoot(const std::vector<std::string>& roots, const std::string& path) {
    int best = -1;
    for (std::size_t i = 0; i < roots.size(); ++i) {
        if (within(path, roots[i]) &&
            (best < 0 || roots[i].size() > roots[static_cast<std::size_t>(best)].size())) {
            best = static_cast<int>(i);
        }
    }
    return best;
}

struct Resolved {
    std::string root;       // configured
    std::string canonical;  // realpath of the root
};

// Every root that resolves now (a missing drive just drops its root for this call).
std::vector<Resolved> resolveRoots(const std::vector<std::string>& roots) {
    std::vector<Resolved> out;
    for (const auto& r : roots) {
        std::error_code ec;
        auto c = fs::canonical(r, ec);
        if (!ec) out.push_back({r, c.string()});
    }
    return out;
}

// The display path of canonical `c` (under the configured root it sits in, longest
// canonical match), or "" when it is outside every root.
std::string displayPath(const std::vector<Resolved>& roots, const std::string& c,
                        std::string* rootOut) {
    const Resolved* best = nullptr;
    for (const auto& r : roots) {
        if (within(c, r.canonical) && (!best || r.canonical.size() > best->canonical.size())) {
            best = &r;
        }
    }
    if (!best) return {};
    if (rootOut) *rootOut = best->root;
    if (best->canonical == "/") return withoutTrailingSlash(best->root + c);
    return best->root + c.substr(best->canonical.size());
}

JsonValue folder(const std::string& name, const std::string& path) {
    return {{"name", name}, {"path", path}};
}

} // namespace

struct FolderBrowser::State {
    struct Slot {
        bool done = false;
        SvcResult<JsonValue> result = SvcResult<JsonValue>::err(ServiceError::internal("pending"));
        std::chrono::steady_clock::time_point at{};
    };
    std::mutex mu;
    std::map<std::string, Slot> slots;
};

bool FolderBrowser::deniedRoot(const std::string& root) {
    // Never a root (lane L4): home folders, the system's own folders, and a whole drive under
    // /mnt or /media (pick a folder on it instead). Checked on the path as written and on
    // where it resolves, so a symlink can't point a root back into one of these.
    static const char* const kUnder[] = {"/home", "/root", "/etc", "/proc", "/sys", "/dev",
                                         "/boot", "/run", "/var", "/usr", "/bin", "/sbin",
                                         "/lib", "/lib64", "/snap"};
    auto denied = [](const std::string& p) {
        for (const char* d : kUnder) {
            const std::string dir = d;
            if (p == dir || p.rfind(dir + "/", 0) == 0) return true;
        }
        for (const char* top : {"/mnt", "/media"}) {
            const std::string t = top;
            if (p == t) return true;
            if (p.rfind(t + "/", 0) == 0) {
                // /mnt/<drive> is a whole drive; /media/<user>/<drive> too.
                const std::string rest = p.substr(t.size() + 1);
                const auto slashes = std::count(rest.begin(), rest.end(), '/');
                if (slashes == 0 || (t == "/media" && slashes == 1)) return true;
            }
        }
        return false;
    };
    if (denied(root)) return true;
    std::error_code ec;
    const auto resolved = std::filesystem::weakly_canonical(root, ec);
    return !ec && denied(withoutTrailingSlash(resolved.string()));
}

bool FolderBrowser::safePath(const std::string& p) {
    if (p.empty() || p[0] != '/' || p.size() > kMaxPath) return false;
    if (p.find('\0') != std::string::npos || hasControl(p)) return false;
    return p.find("..") == std::string::npos;
}

std::vector<std::string> FolderBrowser::rootsFromConfig(const Config& config) {
    std::vector<std::string> out;
    std::set<std::string> seen;
    const std::string raw = config.get(kConfigKey, "");
    std::size_t start = 0;
    while (start <= raw.size()) {
        const auto comma = raw.find(',', start);
        const auto end = comma == std::string::npos ? raw.size() : comma;
        const std::string item = withoutTrailingSlash(StringUtil::trim(raw.substr(start, end - start)));
        start = end + 1;
        if (item.empty()) {
            if (comma == std::string::npos) break;
            continue;
        }
        if (!safePath(item) || item == "/") {
            Logger::warn("assistant", "storage_browse_roots: entry ignored (absolute, no \"..\", not /)",
                         {{"entry", item}});
        } else if (deniedRoot(item)) {
            Logger::warn("assistant",
                         "storage_browse_roots: entry ignored (home, system folder or a whole drive)",
                         {{"entry", item}});
        } else if (out.size() >= kMaxRoots) {
            Logger::warn("assistant", "storage_browse_roots: too many entries, rest ignored",
                         {{"max", kMaxRoots}});
            break;
        } else if (seen.insert(item).second) {
            out.push_back(item);
        }
        if (comma == std::string::npos) break;
    }
    return out;
}

FolderBrowser::FolderBrowser(std::vector<std::string> roots, Runner runner)
    : roots_(std::move(roots)), runner_(std::move(runner)), state_(std::make_shared<State>()) {}

SvcResult<JsonValue> FolderBrowser::list(const std::vector<std::string>& roots,
                                         const std::string& rawPath, const std::string& cursor,
                                         std::size_t pageSize) {
    using R = SvcResult<JsonValue>;
    if (roots.empty()) {
        return R::err(ServiceError::serviceUnavailable(
            "Folder browsing is off: no approved folders (storage_browse_roots)"));
    }
    if (!cursor.empty() && (cursor.size() > 255 || cursor.find('/') != std::string::npos ||
                            cursor.find('\0') != std::string::npos || hasControl(cursor))) {
        return R::err(ServiceError::badRequest("cursor is not valid"));
    }

    // No path: the approved folders themselves (no disk access).
    if (rawPath.empty()) {
        JsonValue folders = JsonValue::array();
        for (const auto& r : roots) folders.push_back(folder(r, r));
        return R::ok({{"path", ""}, {"root", ""}, {"parent", nullptr}, {"folders", folders},
                      {"next_cursor", nullptr}});
    }

    if (!safePath(rawPath)) {
        return R::err(ServiceError::badRequest(
            "path must be an absolute path (starting with /) without \"..\""));
    }
    const std::string path = withoutTrailingSlash(rawPath);
    // Text first: a path outside every root is refused without touching the disk.
    if (textualRoot(roots, path) < 0) {
        return R::err(ServiceError::forbidden("That folder is outside the approved folders"));
    }

    std::error_code ec;
    const auto canon = fs::canonical(path, ec);
    if (ec) {
        if (ec == std::errc::no_such_file_or_directory || ec == std::errc::not_a_directory) {
            return R::err(ServiceError::notFound("That folder no longer exists"));
        }
        if (ec == std::errc::permission_denied) {
            return R::err(ServiceError::forbidden("Forge can't read that folder"));
        }
        return R::err(ServiceError::internal("Could not open that folder"));
    }
    // Then the real location: a symlink out of every root is refused.
    const auto resolved = resolveRoots(roots);
    std::string root;
    const std::string display = displayPath(resolved, canon.string(), &root);
    if (display.empty()) {
        return R::err(ServiceError::forbidden("That folder is outside the approved folders"));
    }
    if (!fs::is_directory(canon, ec) || ec) {
        return R::err(ServiceError::badRequest("That is not a folder"));
    }

    std::vector<std::string> names;
    fs::directory_iterator it(canon, fs::directory_options::skip_permission_denied, ec);
    if (ec) {
        if (ec == std::errc::permission_denied) {
            return R::err(ServiceError::forbidden("Forge can't read that folder"));
        }
        return R::err(ServiceError::internal("Could not open that folder"));
    }
    for (const fs::directory_iterator end; it != end; it.increment(ec)) {
        if (ec) break;
        const std::string name = it->path().filename().string();
        if (name.empty() || name[0] == '.' || hasControl(name)) continue;
        if (!cursor.empty() && name <= cursor) continue;
        if (display.size() + 1 + name.size() > kMaxPath) continue;  // can't be saved anyway
        std::error_code e2;
        if (!it->is_directory(e2) || e2) continue;  // follows symlinks
        if (it->is_symlink(e2)) {
            const auto target = fs::canonical(it->path(), e2);
            if (e2 || displayPath(resolved, target.string(), nullptr).empty()) continue;
        }
        names.push_back(name);
    }
    std::sort(names.begin(), names.end());

    JsonValue folders = JsonValue::array();
    const std::size_t n = std::min(names.size(), pageSize);
    for (std::size_t i = 0; i < n; ++i) {
        folders.push_back(folder(names[i], display == "/" ? "/" + names[i] : display + "/" + names[i]));
    }
    JsonValue next = nullptr;
    if (names.size() > pageSize && n > 0) next = names[n - 1];

    JsonValue parent = "";  // "" = back to the list of approved folders
    if (display != root) {
        const auto slash = display.find_last_of('/');
        parent = slash == 0 ? std::string("/") : display.substr(0, slash);
    }
    return R::ok({{"path", display}, {"root", root}, {"parent", parent}, {"folders", folders},
                  {"next_cursor", next}});
}

FolderBrowser::Outcome FolderBrowser::browse(const std::string& path, const std::string& cursor) {
    Outcome out;
    // Answers that need no disk: off, the roots, a bad path or cursor, outside every root.
    const bool badCursor = !cursor.empty() && (cursor.size() > 255 || cursor.find('/') != std::string::npos ||
                                               hasControl(cursor));
    if (roots_.empty() || path.empty() || !safePath(path) || badCursor ||
        textualRoot(roots_, withoutTrailingSlash(path)) < 0) {
        out.result = list(roots_, path, cursor);
        return out;
    }
    if (!runner_) {
        out.result = list(roots_, path, cursor);
        return out;
    }

    const std::string key = path + '\n' + cursor;
    const auto now = std::chrono::steady_clock::now();
    {
        std::lock_guard<std::mutex> lock(state_->mu);
        auto& slots = state_->slots;
        for (auto it = slots.begin(); it != slots.end();) {
            if (it->second.done && now - it->second.at > kResultTtl) it = slots.erase(it);
            else ++it;
        }
        auto found = slots.find(key);
        if (found != slots.end()) {
            if (found->second.done) {
                out.result = found->second.result;
                return out;
            }
            out.pending = true;
            return out;
        }
        if (slots.size() >= kMaxCached) {
            out.result = SvcResult<JsonValue>::err([] {
                auto e = ServiceError::serviceUnavailable("Too many folders opening at once; try again");
                e.retryAfterSeconds = 1;
                return e;
            }());
            return out;
        }
        slots.emplace(key, State::Slot{});
    }

    auto state = state_;
    auto roots = roots_;
    const bool queued = runner_("folders:" + key, [state, roots, key, path, cursor] {
        auto result = list(roots, path, cursor);
        std::lock_guard<std::mutex> lock(state->mu);
        auto it = state->slots.find(key);
        if (it == state->slots.end()) return;
        it->second.done = true;
        it->second.result = std::move(result);
        it->second.at = std::chrono::steady_clock::now();
    });

    std::lock_guard<std::mutex> lock(state_->mu);
    auto it = state_->slots.find(key);
    if (!queued) {
        if (it != state_->slots.end() && !it->second.done) state_->slots.erase(it);
        auto e = ServiceError::serviceUnavailable("The server is busy; try again");
        e.retryAfterSeconds = 1;
        out.result = SvcResult<JsonValue>::err(e);
        return out;
    }

    // An inline runner (tests) has finished already.
    if (it != state_->slots.end() && it->second.done) {
        out.result = it->second.result;
        return out;
    }
    out.pending = true;
    return out;
}

} // namespace forge
