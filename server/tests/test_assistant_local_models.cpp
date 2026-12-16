// Fix list 24 (PR 3a): the installed local models behind the LLM settings page's dropdowns.
// The folder scan, the /v1/models parse, the merge, and the background refresh with its cache.
#include <catch2/catch_test_macros.hpp>

#include "services/assistant/LlmClient.h"
#include "services/assistant/LocalModels.h"
#include "http_test_helpers.h"

#include <atomic>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

using namespace forge;
namespace fs = std::filesystem;

namespace {

struct TempDir {
    fs::path path;
    explicit TempDir(const std::string& name) : path(fs::temp_directory_path() / name) {
        fs::remove_all(path);
        fs::create_directories(path);
    }
    ~TempDir() { fs::remove_all(path); }
    void file(const std::string& name, std::size_t bytes) const {
        std::ofstream f(path / name, std::ios::binary);
        f << std::string(bytes, 'x');
    }
};

const LocalModelInfo* find(const std::vector<LocalModelInfo>& v, const std::string& id) {
    for (const auto& m : v) if (m.id == id) return &m;
    return nullptr;
}

} // namespace

TEST_CASE("Fix 24: the folder scan lists top-level .gguf files only", "[assistant][local_models]") {
    TempDir d("forge_local_models_scan");
    d.file("Qwen3-8B-Q4_K_M.gguf", 10);
    d.file("tiny.GGUF", 3);                 // any case
    d.file("notes.txt", 5);                 // not a model
    d.file(".hidden.gguf", 5);              // hidden
    fs::create_directories(d.path / "gemma-3-4b");  // sub-folder (multimodal layout)
    { std::ofstream f(d.path / "gemma-3-4b" / "gemma.gguf"); f << "x"; }
    fs::create_directories(d.path / "folder.gguf");  // a folder named like a model
    fs::create_symlink(d.path / "Qwen3-8B-Q4_K_M.gguf", d.path / "link.gguf");  // symlink

    std::string err;
    auto files = LocalModels::scanDir(d.path.string(), &err);
    CHECK(err.empty());
    REQUIRE(files.size() == 2);
    CHECK(files[0].name == "Qwen3-8B-Q4_K_M.gguf");
    CHECK(files[0].sizeBytes == 10);
    CHECK(files[1].name == "tiny.GGUF");
    CHECK(files[1].sizeBytes == 3);

    std::string missing;
    CHECK(LocalModels::scanDir((d.path / "nope").string(), &missing).empty());
    CHECK_FALSE(missing.empty());
    CHECK(LocalModels::scanDir("").empty());
}

TEST_CASE("Fix 24: /v1/models answers are parsed, router status included", "[assistant][local_models]") {
    auto list = LocalModels::parseModelList(
        R"({"object":"list","data":[{"id":"qwen3-8b","status":{"value":"loaded","args":[]}},)"
        R"({"id":"gemma"},{"id":""},{"nope":1},"junk"]})");
    REQUIRE(list);
    REQUIRE(list->size() == 2);
    CHECK((*list)[0].id == "qwen3-8b");
    CHECK((*list)[0].status == "loaded");
    CHECK((*list)[1].id == "gemma");
    CHECK((*list)[1].status.empty());

    // Router mode: the preset name differs from the file; status.args names the file.
    auto router = LocalModels::parseModelList(
        R"({"data":[{"id":"qwen3-4b-instruct-2507","status":{"value":"unloaded","args":)"
        R"(["llama-server","--alias","qwen3-4b-instruct-2507","--model","/srv/models/Qwen3-4B-Q4_K_M.gguf"]}}]})");
    REQUIRE(router);
    CHECK((*router)[0].path == "/srv/models/Qwen3-4B-Q4_K_M.gguf");
    auto merged = LocalModels::merge({{"Qwen3-4B-Q4_K_M.gguf", 9}}, router);
    REQUIRE(merged.size() == 1);
    CHECK(merged[0].id == "qwen3-4b-instruct-2507");
    CHECK(merged[0].file == "Qwen3-4B-Q4_K_M.gguf");
    CHECK(merged[0].sizeBytes == 9);

    CHECK_FALSE(LocalModels::parseModelList("not json"));
    CHECK_FALSE(LocalModels::parseModelList(R"({"models":[]})"));
    CHECK_FALSE(LocalModels::parseModelList("[]"));
    CHECK(LocalModels::parseModelList(R"({"data":[]})")->empty());
}

TEST_CASE("Fix 24: served and on-disk models merge without duplicates", "[assistant][local_models]") {
    std::vector<LocalModels::DiskFile> disk = {
        {"Qwen3-8B-Q4_K_M.gguf", 100}, {"llama-3.2-1b.gguf", 50}, {"unused.gguf", 7}};
    std::vector<LocalModels::Served> served = {
        {"Qwen3-8B-Q4_K_M", "loaded"},          // router mode: the file's stem
        {"/srv/models/llama-3.2-1b.gguf", ""},  // single-model mode: the file's path
        {"qwen3:4b", ""},                       // Ollama tag, no file here
        {"qwen3:4b", ""},                       // listed twice
    };
    auto out = LocalModels::merge(disk, served);
    REQUIRE(out.size() == 4);
    // Served first (by id), then disk-only.
    CHECK(out[0].id == "/srv/models/llama-3.2-1b.gguf");
    CHECK(out[3].id == "unused");

    auto* q = find(out, "Qwen3-8B-Q4_K_M");
    REQUIRE(q);
    CHECK(q->served);
    CHECK(q->onDisk);
    CHECK(q->file == "Qwen3-8B-Q4_K_M.gguf");
    CHECK(q->sizeBytes == 100);
    CHECK(q->status == "loaded");

    auto* l = find(out, "/srv/models/llama-3.2-1b.gguf");
    REQUIRE(l);
    CHECK(l->onDisk);
    CHECK(l->sizeBytes == 50);

    auto* o = find(out, "qwen3:4b");
    REQUIRE(o);
    CHECK(o->served);
    CHECK_FALSE(o->onDisk);

    auto* u = find(out, "unused");
    REQUIRE(u);
    CHECK_FALSE(u->served);
    CHECK(u->onDisk);
    CHECK(u->file == "unused.gguf");

    // Endpoint down: the disk list only.
    auto diskOnly = LocalModels::merge(disk, std::nullopt);
    REQUIRE(diskOnly.size() == 3);
    for (const auto& m : diskOnly) CHECK_FALSE(m.served);
}

TEST_CASE("Fix 24: view() never blocks; it refreshes in the background and caches",
          "[assistant][local_models]") {
    TempDir d("forge_local_models_view");
    d.file("a.gguf", 4);
    std::atomic<int> calls{0};
    LocalModels models(d.path.string(), [&](const std::string& url) {
        calls++;
        CHECK(url == "http://llm.test");
        return std::optional<std::vector<LocalModels::Served>>(
            std::vector<LocalModels::Served>{{"a", "loaded"}, {"b", "unloaded"}});
    });

    auto first = models.view("http://llm.test");
    CHECK(first["pending"] == true);
    CHECK(first["models"].empty());
    REQUIRE(models.waitIdle(std::chrono::seconds(5)));

    auto second = models.view("http://llm.test");
    CHECK(second["pending"] == false);
    CHECK(second["endpoint_reachable"] == true);
    CHECK(second["models_dir"] == d.path.string());
    CHECK(second["folder_error"].is_null());
    REQUIRE(second["models"].size() == 2);
    CHECK(second["models"][0]["id"] == "a");
    CHECK(second["models"][0]["on_disk"] == true);
    CHECK(second["models"][0]["size_bytes"] == 4);
    CHECK(second["models"][0]["status"] == "loaded");
    CHECK(second["models"][1]["id"] == "b");
    CHECK(second["models"][1]["on_disk"] == false);
    CHECK(calls == 1);

    // Cached: no new call inside the cache time.
    models.view("http://llm.test");
    REQUIRE(models.waitIdle(std::chrono::seconds(5)));
    CHECK(calls == 1);

    // refresh=1 forces one.
    CHECK(models.view("http://llm.test", true)["pending"] == true);
    REQUIRE(models.waitIdle(std::chrono::seconds(5)));
    CHECK(calls == 2);
}

TEST_CASE("Fix 24: another endpoint URL or none is not answered from the old cache",
          "[assistant][local_models]") {
    TempDir d("forge_local_models_url");
    d.file("disk-only.gguf", 1);
    std::atomic<int> calls{0};
    LocalModels models(d.path.string(), [&](const std::string&) {
        calls++;
        return std::optional<std::vector<LocalModels::Served>>();  // unreachable
    });
    models.view("http://one.test");
    REQUIRE(models.waitIdle(std::chrono::seconds(5)));
    auto down = models.view("http://one.test");
    CHECK(down["endpoint_reachable"] == false);
    REQUIRE(down["models"].size() == 1);
    CHECK(down["models"][0]["id"] == "disk-only");
    CHECK(down["models"][0]["served"] == false);

    auto other = models.view("");
    CHECK(other["pending"] == true);
    CHECK(other["models"].empty());
    REQUIRE(models.waitIdle(std::chrono::seconds(5)));
    auto none = models.view("");
    CHECK(none["endpoint_reachable"].is_null());  // no endpoint set
    CHECK(none["models"].size() == 1);
    CHECK(calls == 1);  // "" never calls out
}

TEST_CASE("Fix 24: the real fetch reads GET /v1/models from the endpoint", "[assistant][local_models]") {
    test::StubHttpServer stub([](const std::string& target) -> test::StubHttpServer::Reply {
        if (target == "/v1/models") return {200, R"({"data":[{"id":"served-one"}]})"};
        return {404, "{}"};
    });
    REQUIRE(stub.ok());
    LocalModels models("");
    models.view(stub.baseUrl() + "/");  // a trailing slash is fine
    REQUIRE(models.waitIdle(std::chrono::seconds(10)));
    auto v = models.view(stub.baseUrl() + "/");
    CHECK(v["endpoint_reachable"] == true);
    REQUIRE(v["models"].size() == 1);
    CHECK(v["models"][0]["id"] == "served-one");
    CHECK(v["models"][0]["on_disk"] == false);
    REQUIRE_FALSE(stub.requestLines().empty());
    CHECK(stub.requestLines()[0].rfind("GET /v1/models ", 0) == 0);

    test::StubHttpServer broken([](const std::string&) -> test::StubHttpServer::Reply {
        return {500, "oops"};
    });
    REQUIRE(broken.ok());
    models.view(broken.baseUrl());
    REQUIRE(models.waitIdle(std::chrono::seconds(10)));
    CHECK(models.view(broken.baseUrl())["endpoint_reachable"] == false);
}

// ── Step 3b: llama-server router mode as Forge's local endpoint ──

namespace {

HttpLlmClient::Options routerOptions(const std::string& url, const std::string& model) {
    HttpLlmClient::Options o;
    o.baseUrl = url;
    o.model = model;
    o.timeoutSeconds = 5;
    o.loadTimeoutSeconds = 40;
    return o;
}

const char* kPickBody =
    R"({"choices":[{"message":{"content":"{\"skill\":\"echo\"}"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}})";

} // namespace

TEST_CASE("Fix 24: a model that may need loading gets the longer timeout", "[assistant][local_models]") {
    HttpLlmClient::forgetAnswered();
    test::StubHttpServer stub([](const std::string&) -> test::StubHttpServer::Reply {
        return {200, kPickBody};
    });
    REQUIRE(stub.ok());
    HttpLlmClient a(routerOptions(stub.baseUrl(), "model-a"));
    HttpLlmClient b(routerOptions(stub.baseUrl(), "model-b"));
    CHECK(a.effectiveTimeout() == 40);  // nothing answered yet: a load is likely
    REQUIRE(a.completeJson(JsonValue::array({{{"role", "user"}, {"content", "hi"}}}), OrderedJson::object()).isOk());
    CHECK(a.effectiveTimeout() == 5);   // loaded now
    CHECK(b.effectiveTimeout() == 40);  // another model replaces it (one in memory)
    REQUIRE(b.completeJson(JsonValue::array({{{"role", "user"}, {"content", "hi"}}}), OrderedJson::object()).isOk());
    CHECK(a.effectiveTimeout() == 40);
    CHECK(b.effectiveTimeout() == 5);
    // A short load timeout never shortens the normal one.
    auto o = routerOptions(stub.baseUrl(), "model-c");
    o.loadTimeoutSeconds = 1;
    CHECK(HttpLlmClient(o).effectiveTimeout() == 5);
    HttpLlmClient::forgetAnswered();
}

TEST_CASE("Fix 24: a model the router doesn't have is named in the error", "[assistant][local_models]") {
    HttpLlmClient::forgetAnswered();
    test::StubHttpServer stub([](const std::string&) -> test::StubHttpServer::Reply {
        return {400, R"({"error":{"code":400,"message":"model 'qwen9' not found","type":"invalid_request_error"}})"};
    });
    REQUIRE(stub.ok());
    HttpLlmClient c(routerOptions(stub.baseUrl(), "qwen9"));
    auto r = c.completeJson(JsonValue::array({{{"role", "user"}, {"content", "hi"}}}), OrderedJson::object());
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::BadGateway);  // so a Claude route still falls back
    CHECK(r.error().message.find("\"qwen9\" isn't on the model server") != std::string::npos);
    CHECK(c.effectiveTimeout() == 40);  // a failed call doesn't count as loaded
}

TEST_CASE("Fix 24: a timed-out call says the model may still be loading", "[assistant][local_models]") {
    HttpLlmClient::forgetAnswered();
    test::StubHttpServer stub([](const std::string&) -> test::StubHttpServer::Reply {
        std::this_thread::sleep_for(std::chrono::milliseconds(2500));
        return {200, kPickBody};
    });
    REQUIRE(stub.ok());
    auto o = routerOptions(stub.baseUrl(), "slow");
    o.timeoutSeconds = 1;
    o.loadTimeoutSeconds = 1;
    HttpLlmClient c(o);
    auto r = c.completeJson(JsonValue::array({{{"role", "user"}, {"content", "hi"}}}), OrderedJson::object());
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::ServiceUnavailable);
    CHECK(r.error().message.find("may still be loading") != std::string::npos);

    // Nothing listening: the old "not running" message, right away.
    HttpLlmClient down(routerOptions("http://127.0.0.1:9", "x"));
    auto d = down.completeJson(JsonValue::array({{{"role", "user"}, {"content", "hi"}}}), OrderedJson::object());
    REQUIRE(d.isErr());
    CHECK(d.error().message == "The assistant's model is not running");
}

// Hidden: a real llama-server in router mode (fix list 24, 3b). Not run by default.
//   FORGE_TEST_ROUTER_URL=http://127.0.0.1:8093 FORGE_TEST_ROUTER_MODELS=model-a,model-b \
//     ./forge-tests "[assistant_router]"
// Proves: both models are listed, a request by name is answered by that model, and with
// --models-max 1 the other one is unloaded.
TEST_CASE("Fix 24: llama-server router mode end to end", "[.][assistant_router]") {
    const char* url = std::getenv("FORGE_TEST_ROUTER_URL");
    const char* names = std::getenv("FORGE_TEST_ROUTER_MODELS");
    if (!url || !names) { SKIP("FORGE_TEST_ROUTER_URL / FORGE_TEST_ROUTER_MODELS not set"); }
    std::vector<std::string> models;
    std::string all = names;
    for (std::size_t p = 0; p <= all.size();) {
        auto c = all.find(',', p);
        if (c == std::string::npos) c = all.size();
        if (c > p) models.push_back(all.substr(p, c - p));
        p = c + 1;
    }
    REQUIRE(models.size() >= 2);
    HttpLlmClient::forgetAnswered();

    LocalModels list("");
    auto status = [&](const std::string& id) -> std::string {
        list.view(url, true);
        REQUIRE(list.waitIdle(std::chrono::seconds(20)));
        auto v = list.view(url);
        REQUIRE(v["endpoint_reachable"] == true);
        for (const auto& m : v["models"]) {
            if (m["id"] == id) return m["status"].is_string() ? m["status"].get<std::string>() : "";
        }
        FAIL("model " << id << " not listed");
        return "";
    };
    for (const auto& m : models) CHECK(!status(m).empty());

    const OrderedJson schema = OrderedJson::parse(
        R"({"type":"object","required":["skill"],"additionalProperties":false,)"
        R"("properties":{"skill":{"enum":["navigate","search"]}}})");
    for (int round = 0; round < 2; ++round) {
        for (const auto& m : models) {
            auto o = routerOptions(url, m);
            o.timeoutSeconds = 60;
            o.loadTimeoutSeconds = 180;
            o.maxTokens = 16;
            HttpLlmClient c(o);
            auto r = c.completeJson(JsonValue::array({{{"role", "user"}, {"content", "take me to my calendar"}}}),
                                    schema);
            REQUIRE(r.isOk());
            CHECK(r.value().json.contains("skill"));
            CHECK(status(m) == "loaded");
            for (const auto& other : models) {
                if (other != m) CHECK(status(other) != "loaded");
            }
        }
    }
}
