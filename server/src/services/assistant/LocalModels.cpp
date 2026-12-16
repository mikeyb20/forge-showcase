#include "LocalModels.h"

#include "../../util/HttpClient.h"
#include "../../util/Logger.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <map>
#include <system_error>

namespace forge {

namespace {

namespace fs = std::filesystem;

bool endsWithGguf(const std::string& name) {
    if (name.size() <= 5) return false;
    std::string ext = name.substr(name.size() - 5);
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) { return std::tolower(c); });
    return ext == ".gguf";
}

std::string stem(const std::string& name) {
    return endsWithGguf(name) ? name.substr(0, name.size() - 5) : name;
}

// "/srv/models/Qwen3-8B.gguf" or "Qwen3-8B.gguf" or "Qwen3-8B" -> "Qwen3-8B".
std::string matchKey(const std::string& id) {
    auto slash = id.find_last_of('/');
    return stem(slash == std::string::npos ? id : id.substr(slash + 1));
}

std::optional<std::vector<LocalModels::Served>> httpFetch(const std::string& baseUrl) {
    std::string url = baseUrl;
    while (!url.empty() && url.back() == '/') url.pop_back();
    HttpClient http;  // one per call: the handle isn't thread-safe
    auto resp = http.get(url + "/v1/models", {}, LocalModels::kFetchTimeoutSeconds);
    if (resp.statusCode != 200) return std::nullopt;
    return LocalModels::parseModelList(resp.body);
}

} // namespace

LocalModels::LocalModels(std::string modelsDir, Fetcher fetcher, std::chrono::seconds cacheTime)
    : dir_(std::move(modelsDir)),
      fetcher_(fetcher ? std::move(fetcher) : Fetcher(httpFetch)),
      cacheTime_(cacheTime),
      thread_([this] { loop(); }) {}

LocalModels::~LocalModels() {
    {
        std::lock_guard<std::mutex> lock(mu_);
        stop_ = true;
    }
    cv_.notify_all();
    if (thread_.joinable()) thread_.join();
}

std::vector<LocalModels::DiskFile> LocalModels::scanDir(const std::string& dir, std::string* error) {
    std::vector<DiskFile> out;
    if (dir.empty()) return out;
    std::error_code ec;
    fs::directory_iterator it(dir, fs::directory_options::none, ec);
    if (ec) {
        if (error) *error = "The models folder can't be read";
        return out;
    }
    for (; it != fs::directory_iterator(); it.increment(ec)) {
        if (ec) break;
        const auto& entry = *it;
        const std::string name = entry.path().filename().string();
        if (name.empty() || name[0] == '.' || !endsWithGguf(name)) continue;
        std::error_code sec;
        // symlink_status: a link is never followed, even to a real .gguf file.
        if (!fs::is_regular_file(entry.symlink_status(sec)) || sec) continue;
        auto size = entry.file_size(sec);
        if (sec) continue;
        out.push_back({name, static_cast<std::uint64_t>(size)});
    }
    std::sort(out.begin(), out.end(), [](const DiskFile& a, const DiskFile& b) { return a.name < b.name; });
    if (out.size() > kMaxFiles) out.resize(kMaxFiles);
    return out;
}

std::optional<std::vector<LocalModels::Served>> LocalModels::parseModelList(const std::string& body) {
    JsonValue j;
    try {
        j = Json::parse(body);
    } catch (const std::exception&) {
        return std::nullopt;
    }
    // OpenAI and llama-server answer {"data":[...]}; Ollama's /v1/models does too.
    if (!j.is_object() || !j.contains("data") || !j["data"].is_array()) return std::nullopt;
    std::vector<Served> out;
    for (const auto& m : j["data"]) {
        if (!m.is_object() || !m.contains("id") || !m["id"].is_string()) continue;
        Served s;
        s.id = m["id"].get<std::string>();
        if (s.id.empty()) continue;
        if (m.contains("status") && m["status"].is_object() && m["status"].contains("value") &&
            m["status"]["value"].is_string()) {
            s.status = m["status"]["value"].get<std::string>();
        }
        if (m.contains("status") && m["status"].is_object() && m["status"].contains("args") &&
            m["status"]["args"].is_array()) {
            const auto& args = m["status"]["args"];
            for (std::size_t i = 0; i + 1 < args.size(); ++i) {
                if (args[i].is_string() && args[i + 1].is_string() &&
                    (args[i] == "--model" || args[i] == "-m")) {
                    s.path = args[i + 1].get<std::string>();
                    break;
                }
            }
        }
        out.push_back(std::move(s));
    }
    return out;
}

std::vector<LocalModelInfo> LocalModels::merge(const std::vector<DiskFile>& disk,
                                               const std::optional<std::vector<Served>>& served) {
    std::map<std::string, const DiskFile*> byKey;
    for (const auto& f : disk) byKey.emplace(stem(f.name), &f);

    std::map<std::string, LocalModelInfo> servedOut;  // by id: duplicates collapse
    std::map<std::string, bool> usedFiles;
    if (served) {
        for (const auto& s : *served) {
            if (servedOut.count(s.id)) continue;
            LocalModelInfo info;
            info.id = s.id;
            info.served = true;
            info.status = s.status;
            auto hit = byKey.find(matchKey(s.id));
            if (hit == byKey.end() && !s.path.empty()) hit = byKey.find(matchKey(s.path));
            if (hit != byKey.end()) {
                info.onDisk = true;
                info.file = hit->second->name;
                info.sizeBytes = hit->second->sizeBytes;
                usedFiles[hit->second->name] = true;
            }
            servedOut.emplace(s.id, std::move(info));
        }
    }
    std::vector<LocalModelInfo> out;
    for (auto& [id, info] : servedOut) out.push_back(std::move(info));
    for (const auto& f : disk) {
        if (usedFiles.count(f.name)) continue;
        LocalModelInfo info;
        info.id = stem(f.name);
        info.file = f.name;
        info.onDisk = true;
        info.sizeBytes = f.sizeBytes;
        out.push_back(std::move(info));
    }
    return out;
}

LocalModels::Snapshot LocalModels::refreshNow(const std::string& url) const {
    Snapshot snap;
    snap.url = url;
    auto disk = scanDir(dir_, &snap.folderError);
    std::optional<std::vector<Served>> served;
    if (!url.empty()) {
        served = fetcher_(url);
        snap.endpointReachable = served.has_value();
    }
    snap.models = merge(disk, served);
    snap.at = std::chrono::steady_clock::now();
    return snap;
}

void LocalModels::loop() {
    std::unique_lock<std::mutex> lock(mu_);
    while (true) {
        cv_.wait(lock, [this] { return stop_ || queued_.has_value(); });
        if (stop_) return;
        std::string url = *queued_;
        queued_.reset();
        running_ = true;
        runningUrl_ = url;
        lock.unlock();
        Snapshot snap = refreshNow(url);
        lock.lock();
        running_ = false;
        snap_ = std::move(snap);
        cv_.notify_all();
    }
}

JsonValue LocalModels::view(const std::string& endpointUrl, bool refresh) {
    std::lock_guard<std::mutex> lock(mu_);
    const auto now = std::chrono::steady_clock::now();
    const bool fresh = snap_ && snap_->url == endpointUrl && now - snap_->at < cacheTime_ && !refresh;
    // One refresh at a time; a running one for this URL is as good as a new one.
    if (!fresh && !(running_ && runningUrl_ == endpointUrl && !refresh)) {
        queued_ = endpointUrl;
        cv_.notify_all();
    }
    const bool pending = !fresh;

    JsonValue models = JsonValue::array();
    JsonValue reachable = nullptr;
    std::string folderError;
    long long age = -1;
    // A result for another URL would be misleading: only its folder half would still hold.
    if (snap_ && snap_->url == endpointUrl) {
        for (const auto& m : snap_->models) {
            JsonValue o = {{"id", m.id},
                           {"file", m.file},
                           {"on_disk", m.onDisk},
                           {"served", m.served},
                           {"size_bytes", m.sizeBytes}};
            o["status"] = m.status.empty() ? JsonValue(nullptr) : JsonValue(m.status);
            models.push_back(std::move(o));
        }
        if (snap_->endpointReachable) reachable = *snap_->endpointReachable;
        folderError = snap_->folderError;
        age = std::chrono::duration_cast<std::chrono::seconds>(now - snap_->at).count();
    }
    JsonValue out = {
        {"models", std::move(models)},
        {"endpoint_url", endpointUrl},
        {"endpoint_reachable", reachable},
        {"models_dir", dir_},
        {"pending", pending},
        {"age_seconds", age < 0 ? JsonValue(nullptr) : JsonValue(age)},
    };
    out["folder_error"] = folderError.empty() ? JsonValue(nullptr) : JsonValue(folderError);
    return out;
}

bool LocalModels::waitIdle(std::chrono::milliseconds timeout) {
    std::unique_lock<std::mutex> lock(mu_);
    return cv_.wait_for(lock, timeout, [this] { return !running_ && !queued_.has_value(); });
}

} // namespace forge
