#include "GamesService.h"

#include "../util/Logger.h"
#include "../util/UniqueFd.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <vector>

namespace forge {

namespace fs = std::filesystem;

namespace {

constexpr std::uintmax_t kMaxManifestBytes = 64 * 1024;
constexpr std::uintmax_t kMaxStatusBytes = 512 * 1024;
constexpr std::uintmax_t kMaxRequestBytes = 4 * 1024;

std::optional<JsonValue> readJsonFile(const std::string& path, std::uintmax_t maxBytes) {
    std::error_code ec;
    if (!fs::is_regular_file(path, ec)) return std::nullopt;
    auto size = fs::file_size(path, ec);
    if (ec || size > maxBytes) return std::nullopt;
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::ostringstream ss;
    ss << in.rdbuf();
    try {
        auto value = Json::parse(ss.str());
        if (!value.is_object()) return std::nullopt;
        return value;
    } catch (...) {
        return std::nullopt;
    }
}

JsonValue stringOrNull(const JsonValue& obj, const char* key) {
    auto it = obj.find(key);
    if (it != obj.end() && it->is_string()) return *it;
    return nullptr;
}

std::string stringOr(const JsonValue& obj, const char* key, const std::string& def = "") {
    auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : def;
}

// The last maxBytes of s, starting on a UTF-8 character boundary.
std::string tailUtf8(const std::string& s, size_t maxBytes) {
    if (s.size() <= maxBytes) return s;
    size_t start = s.size() - maxBytes;
    while (start < s.size() && (static_cast<unsigned char>(s[start]) & 0xC0) == 0x80) ++start;
    return s.substr(start);
}

std::string isoNowUtc() {
    std::time_t t = std::time(nullptr);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}

int64_t epochMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

bool isKnownAction(const std::string& a) {
    return a == GamesService::kActionRebuild || a == GamesService::kActionMakeLive ||
           a == GamesService::kActionRollback;
}

// One request as the API shows it, pending (done_at null) or done.
JsonValue requestView(const JsonValue& r, bool pending) {
    JsonValue out = JsonValue::object();
    out["id"] = stringOrNull(r, "id");
    out["action"] = stringOrNull(r, "action");
    out["commit"] = stringOrNull(r, "commit");
    out["at"] = stringOrNull(r, "at");
    if (pending) {
        out["done_at"] = nullptr;
        out["ok"] = nullptr;
        out["message"] = nullptr;
    } else {
        out["done_at"] = stringOrNull(r, "done_at");
        auto ok = r.find("ok");
        out["ok"] = (ok != r.end() && ok->is_boolean()) ? *ok : JsonValue(nullptr);
        out["message"] = stringOrNull(r, "message");
    }
    return out;
}

} // namespace

GamesService::GamesService(std::string gamesPath) : gamesPath_(std::move(gamesPath)) {
    while (gamesPath_.size() > 1 && gamesPath_.back() == '/') gamesPath_.pop_back();
}

bool GamesService::isValidSlug(const std::string& slug) {
    if (slug.empty() || slug.size() > 64) return false;
    auto okFirst = [](char c) { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'); };
    if (!okFirst(slug[0])) return false;
    return std::all_of(slug.begin(), slug.end(),
                       [&](char c) { return okFirst(c) || c == '_' || c == '-'; });
}

bool GamesService::isValidCommit(const std::string& commit) {
    if (commit.size() < 7 || commit.size() > 40) return false;
    return std::all_of(commit.begin(), commit.end(),
                       [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

bool GamesService::isValidFileName(const std::string& name) {
    if (name.empty() || name.size() > 255 || name[0] == '.') return false;
    if (name.find("..") != std::string::npos) return false;
    for (char ch : name) {
        auto c = static_cast<unsigned char>(ch);
        if (ch == '/' || ch == '\\' || c < 0x20 || c == 0x7f) return false;
    }
    return true;
}

std::string GamesService::gameDir(const std::string& slug) const {
    return gamesPath_ + "/" + slug;
}

std::string GamesService::requestsDir() const {
    return gamesPath_ + "/requests";
}

// A manifest as the API returns it: known fields only, typed, slug from the folder.
std::optional<JsonValue> GamesService::readManifest(const std::string& path,
                                                    const std::string& slug, bool live) const {
    auto raw = readJsonFile(path, kMaxManifestBytes);
    if (!raw) return std::nullopt;
    std::string commit = stringOr(*raw, "commit");
    if (!isValidCommit(commit)) return std::nullopt;

    JsonValue m = JsonValue::object();
    m["slug"] = slug;
    m["title"] = stringOr(*raw, "title", slug);
    m["repo"] = stringOrNull(*raw, "repo");
    m["commit"] = commit;
    m["built_at"] = stringOrNull(*raw, "built_at");
    auto size = raw->find("size_bytes");
    m["size_bytes"] = (size != raw->end() && size->is_number_integer() && size->get<int64_t>() >= 0)
                          ? *size : JsonValue(nullptr);
    auto sv = raw->find("save_version");
    if (sv != raw->end() && sv->is_string()) {
        m["save_version"] = *sv;
    } else if (sv != raw->end() && sv->is_number()) {
        m["save_version"] = sv->dump();  // a number written by an older script
    } else {
        m["save_version"] = nullptr;
    }
    m["live"] = live;
    return m;
}

std::optional<JsonValue> GamesService::waitingManifest(
    const std::string& slug, const std::optional<JsonValue>& status) const {
    if (!status) return std::nullopt;
    std::string waiting = stringOr(*status, "waiting");
    if (!isValidCommit(waiting)) return std::nullopt;
    return readManifest(gameDir(slug) + "/builds/" + waiting + "/manifest.json", slug, false);
}

SvcResult<JsonValue> GamesService::listGames() const {
    JsonValue out = JsonValue::object();
    out["games"] = JsonValue::array();
    out["next_cursor"] = nullptr;
    if (!enabled()) return SvcResult<JsonValue>::ok(out);

    std::vector<std::string> slugs;
    std::error_code ec;
    for (const auto& de : fs::directory_iterator(gamesPath_, ec)) {
        std::error_code e2;
        std::string name = de.path().filename().string();
        if (name == "requests" || !isValidSlug(name) || !de.is_directory(e2)) continue;
        slugs.push_back(name);
    }
    if (ec) {
        Logger::warn("games", "games_path not readable", {{"path", gamesPath_}, {"error", ec.message()}});
    }
    std::sort(slugs.begin(), slugs.end());

    for (const auto& slug : slugs) {
        auto live = readManifest(gameDir(slug) + "/manifest.json", slug, true);
        auto status = readJsonFile(gameDir(slug) + "/status.json", kMaxStatusBytes);
        auto waiting = waitingManifest(slug, status);
        if (!live && !waiting) continue;
        const JsonValue& any = live ? *live : *waiting;
        JsonValue g = JsonValue::object();
        g["slug"] = slug;
        g["title"] = any["title"];
        g["repo"] = any["repo"];
        g["live"] = live ? *live : JsonValue(nullptr);
        g["waiting"] = waiting ? *waiting : JsonValue(nullptr);
        out["games"].push_back(std::move(g));
    }
    return SvcResult<JsonValue>::ok(out);
}

SvcResult<JsonValue> GamesService::liveManifest(const std::string& slug) const {
    if (!enabled() || !isValidSlug(slug)) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Game not found"));
    }
    auto live = readManifest(gameDir(slug) + "/manifest.json", slug, true);
    if (!live) return SvcResult<JsonValue>::err(ServiceError::notFound("No live build"));
    return SvcResult<JsonValue>::ok(*live);
}

// Every checked build folder with a readable manifest, newest built_at first.
JsonValue GamesService::scanBuilds(const std::string& slug, const std::string& liveCommit) const {
    std::vector<JsonValue> found;
    std::error_code ec;
    for (const auto& de : fs::directory_iterator(gameDir(slug) + "/builds", ec)) {
        std::error_code e2;
        std::string name = de.path().filename().string();
        if (!isValidCommit(name) || !de.is_directory(e2)) continue;  // skips .incoming-*
        auto m = readManifest(de.path().string() + "/manifest.json", slug, name == liveCommit);
        if (!m || (*m)["commit"] != name) continue;
        found.push_back(std::move(*m));
    }
    std::sort(found.begin(), found.end(), [](const JsonValue& a, const JsonValue& b) {
        std::string ta = a["built_at"].is_string() ? a["built_at"].get<std::string>() : "";
        std::string tb = b["built_at"].is_string() ? b["built_at"].get<std::string>() : "";
        if (ta != tb) return ta > tb;
        return a["commit"].get<std::string>() < b["commit"].get<std::string>();
    });
    JsonValue arr = JsonValue::array();
    for (auto& m : found) arr.push_back(std::move(m));
    return arr;
}

// Pending request files for this slug, then the build script's recent results.
JsonValue GamesService::requestsFor(const std::string& slug,
                                    const std::optional<JsonValue>& status) const {
    std::vector<JsonValue> pending;
    std::error_code ec;
    for (const auto& de : fs::directory_iterator(requestsDir(), ec)) {
        std::string name = de.path().filename().string();
        if (name.empty() || name[0] == '.' || de.path().extension() != ".json") continue;
        auto r = readJsonFile(de.path().string(), kMaxRequestBytes);
        if (!r || stringOr(*r, "slug") != slug) continue;
        pending.push_back(requestView(*r, true));
    }
    std::sort(pending.begin(), pending.end(), [](const JsonValue& a, const JsonValue& b) {
        auto id = [](const JsonValue& r) { return r["id"].is_string() ? r["id"].get<std::string>() : ""; };
        return id(a) > id(b);  // ids start with epoch ms: newest first
    });

    JsonValue arr = JsonValue::array();
    for (auto& r : pending) arr.push_back(std::move(r));
    if (status) {
        for (const char* key : {"done_requests", "requests"}) {
            auto it = status->find(key);
            if (it == status->end() || !it->is_array()) continue;
            size_t n = 0;
            for (const auto& r : *it) {
                if (n++ >= kMaxRecentRequests) break;
                if (r.is_object()) arr.push_back(requestView(r, false));
            }
            break;
        }
    }
    return arr;
}

SvcResult<JsonValue> GamesService::builds(const std::string& slug) const {
    std::error_code ec;
    if (!enabled() || !isValidSlug(slug) || !fs::is_directory(gameDir(slug), ec)) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Game not found"));
    }
    auto live = readManifest(gameDir(slug) + "/manifest.json", slug, true);
    auto status = readJsonFile(gameDir(slug) + "/status.json", kMaxStatusBytes);
    std::string liveCommit = live ? (*live)["commit"].get<std::string>() : "";

    JsonValue out = JsonValue::object();
    out["live"] = live ? *live : JsonValue(nullptr);
    auto waiting = waitingManifest(slug, status);
    out["waiting"] = waiting ? *waiting : JsonValue(nullptr);
    out["builds"] = scanBuilds(slug, liveCommit);

    out["last_build"] = nullptr;
    if (status) {
        // Flat {at, ok, commit, step, log_tail} or nested under last_build.
        auto nested = status->find("last_build");
        const JsonValue& lb = (nested != status->end() && nested->is_object()) ? *nested : *status;
        if (lb.contains("at")) {
            JsonValue v = JsonValue::object();
            v["at"] = stringOrNull(lb, "at");
            v["commit"] = stringOrNull(lb, "commit");
            auto ok = lb.find("ok");
            v["ok"] = (ok != lb.end() && ok->is_boolean()) ? *ok : JsonValue(nullptr);
            v["step"] = stringOrNull(lb, "step");
            v["log_tail"] = tailUtf8(stringOr(lb, "log_tail"), kMaxLogTailBytes);
            out["last_build"] = std::move(v);
        }
    }
    out["requests"] = requestsFor(slug, status);
    out["next_cursor"] = nullptr;
    return SvcResult<JsonValue>::ok(out);
}

SvcResult<JsonValue> GamesService::request(const std::string& slug, const std::string& action,
                                           const std::string& commit, int userId) {
    using R = SvcResult<JsonValue>;
    if (!isKnownAction(action)) return R::err(ServiceError::badRequest("Unknown action"));
    std::error_code ec;
    if (!enabled() || !isValidSlug(slug) || !fs::is_directory(gameDir(slug), ec)) {
        return R::err(ServiceError::notFound("Game not found"));
    }

    JsonValue req = JsonValue::object();
    if (action == kActionMakeLive) {
        if (!isValidCommit(commit)) return R::err(ServiceError::badRequest("Invalid commit"));
        if (!readManifest(gameDir(slug) + "/builds/" + commit + "/manifest.json", slug, false)) {
            return R::err(ServiceError::notFound("No such build"));
        }
        req["commit"] = commit;
    } else {
        req["commit"] = nullptr;
    }
    if (action == kActionRollback) {
        auto live = readManifest(gameDir(slug) + "/manifest.json", slug, true);
        std::string liveCommit = live ? (*live)["commit"].get<std::string>() : "";
        bool hasOther = false;
        for (const auto& b : scanBuilds(slug, liveCommit)) {
            if (b["commit"] != liveCommit) { hasOther = true; break; }
        }
        if (!live || !hasOther) {
            return R::err(ServiceError::conflict("No earlier build to roll back to"));
        }
    }

    std::lock_guard<std::mutex> lock(requestMutex_);
    const std::string dir = requestsDir();
    fs::create_directories(dir, ec);  // usually made by the setup paste; fine if it exists
    for (const auto& de : fs::directory_iterator(dir, ec)) {
        std::string name = de.path().filename().string();
        if (name.empty() || name[0] == '.') continue;
        auto r = readJsonFile(de.path().string(), kMaxRequestBytes);
        if (r && stringOr(*r, "slug") == slug && stringOr(*r, "action") == action) {
            return R::err(ServiceError::conflict("That request is already waiting"));
        }
    }
    if (ec) {
        Logger::error("games", "requests folder not readable", {{"path", dir}, {"error", ec.message()}});
        return R::err(ServiceError::internal("Games requests folder is not set up"));
    }

    const std::string id = std::to_string(epochMs()) + "-" + slug + "-" + action;
    req["id"] = id;
    req["action"] = action;
    req["slug"] = slug;
    req["requested_by"] = userId;
    req["at"] = isoNowUtc();

    // Written under a dot-name, then renamed, so the build script's path unit
    // never sees half a file.
    const std::string tmp = dir + "/.tmp-" + id;
    const std::string final = dir + "/" + id + ".json";
    // Mode 0640 whatever the umask: forge-build reads it through the group.
    {
        const std::string body = req.dump();
        UniqueFd fd(::open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0640));
        bool ok = static_cast<bool>(fd) && ::fchmod(fd.get(), 0640) == 0 &&
                  ::write(fd.get(), body.data(), body.size()) == static_cast<ssize_t>(body.size());
        if (!ok) {
            std::remove(tmp.c_str());
            Logger::error("games", "request not written", {{"path", tmp}});
            return R::err(ServiceError::internal("Games requests folder is not writable"));
        }
    }
    fs::rename(tmp, final, ec);
    if (ec) {
        std::remove(tmp.c_str());
        Logger::error("games", "request not renamed", {{"path", final}, {"error", ec.message()}});
        return R::err(ServiceError::internal("Games requests folder is not writable"));
    }
    Logger::info("games", "Build request queued",
                 {{"id", id}, {"slug", slug}, {"action", action}, {"user_id", userId}});

    JsonValue out = JsonValue::object();
    out["request"] = req;
    return R::ok(out);
}

std::string GamesService::buildFilePath(const std::string& slug, const std::string& commit,
                                        const std::string& file) const {
    if (!enabled() || !isValidSlug(slug) || !isValidCommit(commit) || !isValidFileName(file)) {
        return "";
    }
    std::error_code ec;
    const fs::path buildDir = fs::path(gameDir(slug)) / "builds" / commit;
    const fs::path path = buildDir / file;
    if (!fs::is_regular_file(path, ec)) return "";
    // Refuse anything that resolves outside its own build folder (a symlink).
    auto realDir = fs::canonical(buildDir, ec);
    if (ec) return "";
    auto realFile = fs::canonical(path, ec);
    if (ec || realFile.parent_path() != realDir) return "";
    return realFile.string();
}

} // namespace forge
