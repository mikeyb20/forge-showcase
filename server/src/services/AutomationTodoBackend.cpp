#include "AutomationTodoBackend.h"

#include "AutomationStateService.h"
#include "../util/Config.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cctype>
#include <fstream>
#include <sstream>
#include <utility>

namespace forge {

namespace {

constexpr const char* kLog = "todos";
constexpr const char* kFailMessage =
    "Could not reach the automation repo. Your changes are saved in Forge and will sync later.";
constexpr const char* kTimeoutMessage =
    "The automation repo took too long to answer. Your changes are saved in Forge and will sync later.";
constexpr size_t kLoggedStderr = 2000;

bool isHexOf(const std::string& s, size_t minLen, size_t maxLen) {
    return s.size() >= minLen && s.size() <= maxLen &&
           s.find_first_not_of("0123456789abcdef") == std::string::npos;
}
bool isSha256Hex(const std::string& s) { return isHexOf(s, 64, 64); }
bool isCommitHex(const std::string& s) { return isHexOf(s, 40, 64); }

std::string sha256OfFile(const std::string& path) {
    try {
        return Crypto::sha256HexFile(path);
    } catch (...) {
        return "";  // missing or unreadable: never trusted
    }
}

bool safePath(const std::string& p) {
    return !p.empty() && p[0] == '/' && p.find("..") == std::string::npos &&
           p.find('\0') == std::string::npos;
}

} // namespace

bool isTrustedScript(const std::string& sha, const std::vector<std::string>& pinned,
                     const std::vector<std::string>& approved) {
    if (!isSha256Hex(sha)) return false;
    return std::find(pinned.begin(), pinned.end(), sha) != pinned.end() ||
           std::find(approved.begin(), approved.end(), sha) != approved.end();
}

// ─── Config ─────────────────────────────────────────────────

AutomationTodoConfig AutomationTodoConfig::fromConfig(const Config& config) {
    AutomationTodoConfig c;
    c.clonePath = config.get("automation_clone_path", "");
    while (c.clonePath.size() > 1 && c.clonePath.back() == '/') c.clonePath.pop_back();
    c.branch = config.get("automation_branch", "main");
    if (c.branch.empty()) c.branch = "main";
    c.gitPath = config.get("git_path", "git");
    if (c.gitPath.empty()) c.gitPath = "git";
    c.pythonPath = config.get("python_path", "python3");
    if (c.pythonPath.empty()) c.pythonPath = "python3";
    c.sshKeyPath = config.get("automation_git_ssh_key_path", "");
    std::stringstream pins(config.get("automation_todos_sha256", ""));
    for (std::string pin; std::getline(pins, pin, ',');) {
        pin.erase(0, pin.find_first_not_of(" \t"));
        pin.erase(pin.find_last_not_of(" \t") + 1);
        for (auto& ch : pin) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        if (!pin.empty()) c.pinnedSha256.push_back(pin);
    }
    return c;
}

std::string AutomationTodoConfig::validate() const {
    if (!clonePath.empty() && !safePath(clonePath)) {
        return "automation_clone_path must be an absolute path without ..";
    }
    if (!sshKeyPath.empty()) {
        if (!safePath(sshKeyPath) ||
            sshKeyPath.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
                                         "0123456789._/-") != std::string::npos) {
            return "automation_git_ssh_key_path must be an absolute path of letters, digits "
                   "and . _ / - only";
        }
    }
    if (branch.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
                                 "0123456789._/-") != std::string::npos ||
        branch[0] == '-' || branch.find("..") != std::string::npos) {
        return "automation_branch is not a plain branch name";
    }
    if (gitPath[0] == '-' || pythonPath[0] == '-') return "git_path and python_path must be commands";
    for (const auto& pin : pinnedSha256) {
        if (!isSha256Hex(pin)) return "automation_todos_sha256 must be 64-digit hex sha256 values";
    }
    return "";
}

process::RunResult ProcessTodoRunner::run(const std::vector<std::string>& argv,
                                          std::chrono::milliseconds timeout) {
    return process::run(argv, timeout, {"GIT_TERMINAL_PROMPT=0"});
}

// ─── Sync ───────────────────────────────────────────────────

AutomationTodoBackend::AutomationTodoBackend(AutomationTodoConfig config,
                                             std::unique_ptr<TodoCommandRunner> runner)
    : config_(std::move(config)), runner_(std::move(runner)) {
    if (!runner_) runner_ = std::make_unique<ProcessTodoRunner>();
}

std::vector<std::string> AutomationTodoBackend::gitArgs(bool network) const {
    std::vector<std::string> a = {config_.gitPath, "-C", config_.clonePath};
    if (network) {
        // git runs core.sshCommand through a shell; the key path was checked
        // to hold only safe characters (AutomationTodoConfig::validate).
        std::string ssh = "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new";
        if (!config_.sshKeyPath.empty()) {
            ssh += " -i " + config_.sshKeyPath + " -o IdentitiesOnly=yes";
        }
        a.push_back("-c");
        a.push_back("core.sshCommand=" + ssh);
    }
    return a;
}

std::optional<JsonValue> AutomationTodoBackend::readCloneTodos() const {
    std::ifstream f(config_.clonePath + "/" + AutomationStateService::kTodosPath);
    if (!f) return std::nullopt;
    std::ostringstream ss;
    ss << f.rdbuf();
    try {
        JsonValue doc = JsonValue::parse(ss.str());
        if (doc.is_object() && doc.contains("items") && doc["items"].is_array()) return doc;
    } catch (...) {
    }
    return std::nullopt;
}

void AutomationTodoBackend::rollback(const char* step) {
    auto args = gitArgs(false);
    args.insert(args.end(), {"reset", "--hard", "--quiet", "origin/" + config_.branch});
    auto r = runner_->run(args, std::chrono::seconds(kResetSeconds));
    if (!r.ok()) {
        Logger::error(kLog, "Clone reset after a failed to-do sync failed",
                      {{"failed_step", std::string(step)}, {"exit_code", r.exitCode},
                       {"error", r.error}, {"stderr", r.err.substr(0, kLoggedStderr)}});
    }
}

SvcResult<AutomationTodoBackend::SyncOutcome> AutomationTodoBackend::sync(
    const JsonValue& ops, const std::vector<std::string>& approved) {
    std::lock_guard<std::mutex> lk(mutex_);
    return syncLocked(ops, approved);
}

SvcResult<AutomationTodoBackend::SyncOutcome> AutomationTodoBackend::syncLocked(
    const JsonValue& ops, const std::vector<std::string>& approved) {
    using Res = SvcResult<SyncOutcome>;
    using namespace std::chrono;
    if (!config_.writable()) {
        return Res::err(ServiceError::serviceUnavailable("automation_clone_path is not set"));
    }
    const auto deadline = steady_clock::now() + seconds(kRunSeconds);
    const size_t sent = ops.is_array() ? ops.size() : 0;

    // A step that failed: log, reset the clone (NF-17) and return the error to hand back.
    auto failed = [&](const char* name, const process::RunResult& out) -> ServiceError {
        Logger::warn(kLog, "To-do sync failed",
                     {{"step", std::string(name)}, {"changes", static_cast<int>(sent)},
                      {"exit_code", out.exitCode}, {"timed_out", out.timedOut},
                      {"error", out.error}, {"stderr", out.err.substr(0, kLoggedStderr)}});
        rollback(name);
        return ServiceError::badGateway(out.timedOut ? kTimeoutMessage : kFailMessage);
    };
    // Runs one step within what is left of the budget.
    auto runStep = [&](const std::vector<std::string>& args) {
        auto left = duration_cast<milliseconds>(deadline - steady_clock::now());
        if (left <= milliseconds(0)) {
            process::RunResult out;
            out.spawned = true;
            out.timedOut = true;
            return out;
        }
        return runner_->run(args, left);
    };
    auto step = [&](const char* name, const std::vector<std::string>& args,
                    process::RunResult& out) -> std::optional<ServiceError> {
        out = runStep(args);
        if (out.ok()) return std::nullopt;
        return failed(name, out);
    };

    // The batch goes in a file inside .git, so it is never committed or seen as untracked.
    const std::string batchPath = config_.clonePath + "/" + kBatchFile;
    if (sent > 0) {
        std::ofstream f(batchPath, std::ios::trunc);
        JsonValue batch = {{"ops", ops}};
        f << batch.dump();
        if (!f) {
            Logger::warn(kLog, "Could not write the to-do batch file", {{"path", batchPath}});
            return Res::err(ServiceError::badGateway(kFailMessage));
        }
    }

    process::RunResult r;
    SyncOutcome out;
    for (int attempt = 0; attempt < kPushAttempts; ++attempt) {
        auto fetch = gitArgs(true);
        fetch.insert(fetch.end(), {"fetch", "--quiet", "origin", config_.branch});
        if (auto e = step("fetch", fetch, r)) return Res::err(*e);

        auto reset = gitArgs(false);
        reset.insert(reset.end(), {"reset", "--hard", "--quiet", "origin/" + config_.branch});
        if (auto e = step("reset", reset, r)) return Res::err(*e);

        out = SyncOutcome{};
        // Audit S-01: the script about to run came from GitHub. Run only a version this
        // box trusts; anyone who can push to the automation repo could otherwise run code
        // here as Forge.
        const std::string scriptPath = config_.clonePath + "/scripts/todos.py";
        out.scriptSha256 = sha256OfFile(scriptPath);
        out.scriptTrusted = isTrustedScript(out.scriptSha256, config_.pinnedSha256, approved);
        if (!out.scriptTrusted) {
            auto head = gitArgs(false);
            head.insert(head.end(), {"rev-parse", "HEAD"});
            auto h = runStep(head);
            if (h.ok()) {
                out.commit = h.out.substr(0, h.out.find_first_of("\r\n"));
                if (!isCommitHex(out.commit)) out.commit.clear();
            }
            if (sent > 0) {
                Logger::warn(kLog, "To-do sync paused: scripts/todos.py is not a trusted version",
                             {{"sha256", out.scriptSha256}, {"commit", out.commit},
                              {"changes", static_cast<int>(sent)}});
            }
            break;  // read the fetched list, run nothing
        }
        if (sent == 0) break;  // a pull: nothing to send

        // todos.py validates and writes state/todos.json itself (the Forge contract).
        // -I: no PYTHON* variables, no user site-packages, no script dir on sys.path
        // (todos.py uses the standard library only).
        std::vector<std::string> script = {config_.pythonPath, "-I", scriptPath, "apply",
                                           "--file", batchPath};
        if (auto e = step("todos.py apply", script, r)) return Res::err(*e);
        JsonValue printed;
        try {
            printed = JsonValue::parse(r.out);
        } catch (...) {
        }
        if (!printed.is_object() || !printed.contains("results") || !printed["results"].is_array() ||
            printed["results"].size() != sent) {
            Logger::warn(kLog, "todos.py apply printed no results",
                         {{"stdout", r.out.substr(0, kLoggedStderr)}});
            rollback("todos.py output");
            return Res::err(ServiceError::badGateway(kFailMessage));
        }
        out.results = printed["results"];
        out.applied = printed.value("applied", 0);
        if (out.applied == 0) break;  // every change had landed already: nothing to commit

        auto add = gitArgs(false);
        add.insert(add.end(), {"add", "--", AutomationStateService::kTodosPath});
        if (auto e = step("git add", add, r)) return Res::err(*e);

        auto commit = gitArgs(false);
        commit.insert(commit.end(),
                      {"-c", std::string("user.name=") + kCommitName, "-c",
                       std::string("user.email=") + kCommitEmail, "commit", "--quiet", "-m",
                       "todos: apply " + std::to_string(out.applied) +
                           (out.applied == 1 ? " change" : " changes") + " from Forge"});
        if (auto e = step("git commit", commit, r)) return Res::err(*e);

        auto push = gitArgs(true);
        push.insert(push.end(), {"push", "--quiet", "origin", "HEAD:" + config_.branch});
        r = runStep(push);
        if (r.ok()) {
            out.pushed = true;
            break;
        }
        // A commit from the automation side landed after our fetch: nothing of ours is on
        // origin. Reset and run the batch again on top of it.
        const bool rejected = r.err.find("[rejected]") != std::string::npos;
        auto e = failed("git push", r);
        if (!rejected || attempt + 1 >= kPushAttempts) return Res::err(e);
        Logger::info(kLog, "To-do push refused by a newer commit; running the batch again on top",
                     {{"attempt", attempt + 1}});
    }

    auto doc = readCloneTodos();
    if (!doc) {
        Logger::warn(kLog, "state/todos.json in the clone is missing or not JSON", {});
        return Res::err(ServiceError::badGateway(kFailMessage));
    }
    out.doc = std::move(*doc);
    return Res::ok(std::move(out));
}

} // namespace forge
