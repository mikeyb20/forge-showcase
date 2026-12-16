#pragma once

#include "../../util/Json.h"

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace forge {

// One model the LLM settings page can pick (docs/assistant.md "Local models").
struct LocalModelInfo {
    std::string id;         // the name to send: the endpoint's id when it serves it, else the file's stem
    std::string file;       // "<name>.gguf" in the models folder; empty when not on disk
    bool onDisk = false;
    bool served = false;    // listed by the endpoint's GET /v1/models
    std::uint64_t sizeBytes = 0;
    std::string status;     // llama-server router mode: loaded | loading | unloaded | sleeping ...; else ""
};

// The installed local models: the endpoint's GET /v1/models merged with a scan of the models
// folder (assistant_models_dir, *.gguf at the top level only). The endpoint call and the scan
// run on this class's own background thread, never on the event loop: view() answers at once
// from the last result and starts a refresh when it is older than the cache time.
class LocalModels {
public:
    struct Served {
        std::string id;
        std::string status;
        std::string path;  // router mode: the instance's --model, from status.args; else ""
    };
    // GET <baseUrl>/v1/models. nullopt = unreachable or not a model list.
    using Fetcher = std::function<std::optional<std::vector<Served>>(const std::string& baseUrl)>;

    static constexpr std::chrono::seconds kCacheTime{60};
    static constexpr int kFetchTimeoutSeconds = 5;
    static constexpr std::size_t kMaxFiles = 200;

    explicit LocalModels(std::string modelsDir, Fetcher fetcher = nullptr,
                         std::chrono::seconds cacheTime = kCacheTime);
    ~LocalModels();
    LocalModels(const LocalModels&) = delete;
    LocalModels& operator=(const LocalModels&) = delete;

    // GET /api/v1/assistant/local-models body (docs/api_reference.md). `endpointUrl` is the
    // saved local URL ("" = no endpoint, folder only). `refresh` drops the cache first.
    // Never blocks: "pending": true means a refresh is running; poll again shortly.
    JsonValue view(const std::string& endpointUrl, bool refresh = false);

    // Tests: wait until no refresh is queued or running.
    bool waitIdle(std::chrono::milliseconds timeout);

    // ── Pure parts (public for tests) ──
    struct DiskFile {
        std::string name;  // "Qwen3-8B-Q4_K_M.gguf"
        std::uint64_t sizeBytes = 0;
    };
    // Regular *.gguf files (any case) directly in `dir`: no sub-folders, no symlinks, no
    // hidden files. Sorted by name, at most kMaxFiles. Sets *error when the folder can't be read.
    static std::vector<DiskFile> scanDir(const std::string& dir, std::string* error = nullptr);
    // An OpenAI-style {"data":[{"id", "status"?: {"value", "args"?}}]} list; nullopt when it
    // isn't one. llama-server router mode names each model's file in status.args ("--model").
    static std::optional<std::vector<Served>> parseModelList(const std::string& body);
    // One entry per model: a served id that matches a file (same name, with or without
    // .gguf, or the file's path), or whose router --model is that file, becomes one entry. Served models first, then disk-only;
    // each part sorted by id.
    static std::vector<LocalModelInfo> merge(const std::vector<DiskFile>& disk,
                                             const std::optional<std::vector<Served>>& served);

private:
    struct Snapshot {
        std::vector<LocalModelInfo> models;
        std::optional<bool> endpointReachable;  // nullopt: no endpoint set
        std::string folderError;
        std::string url;
        std::chrono::steady_clock::time_point at;
    };

    void loop();
    Snapshot refreshNow(const std::string& url) const;

    std::string dir_;
    Fetcher fetcher_;
    std::chrono::seconds cacheTime_;

    mutable std::mutex mu_;
    std::condition_variable cv_;
    std::optional<Snapshot> snap_;
    std::optional<std::string> queued_;  // URL to refresh next
    bool running_ = false;
    std::string runningUrl_;
    bool stop_ = false;
    std::thread thread_;
};

} // namespace forge
