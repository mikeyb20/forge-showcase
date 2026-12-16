#pragma once

#include "../util/Json.h"
#include "../util/Process.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace forge {

class Config;

// server.conf keys for the owner's to-do sync (docs/server_config.md).
struct AutomationTodoConfig {
    std::string clonePath;            // automation_clone_path; empty = read-only
    std::string branch = "main";      // automation_branch
    std::string gitPath = "git";      // git_path
    std::string pythonPath = "python3";  // python_path
    std::string sshKeyPath;           // automation_git_ssh_key_path; empty = ssh's defaults
    // automation_todos_sha256 (audit S-01): sha256 of scripts/todos.py versions this box
    // trusts to run, comma separated. An admin approves new versions in Settings
    // (TodoSyncService keeps those); a version neither lists is never run.
    std::vector<std::string> pinnedSha256;

    static AutomationTodoConfig fromConfig(const Config& config);
    bool writable() const { return !clonePath.empty(); }
    // Empty when valid, else what is wrong (for the log). The clone and key
    // paths must be absolute with no "..", and the key path may hold only
    // letters, digits and . _ / - (git runs core.sshCommand through a shell). Each
    // automation_todos_sha256 entry must be 64 lowercase hex digits.
    std::string validate() const;
};

// Audit S-01: true when `sha` (sha256 hex of scripts/todos.py) is one of the config's
// pins or an admin-approved version. An empty or malformed hash is never trusted.
bool isTrustedScript(const std::string& sha, const std::vector<std::string>& pinned,
                     const std::vector<std::string>& approved);

// Runs one command. Tests inject a fake; the server uses ProcessTodoRunner.
class TodoCommandRunner {
public:
    virtual ~TodoCommandRunner() = default;
    virtual process::RunResult run(const std::vector<std::string>& argv,
                                   std::chrono::milliseconds timeout) = 0;
};

// posix_spawnp through util/Process (fixed argv, never a shell), with
// GIT_TERMINAL_PROMPT=0 so git never waits for a password.
class ProcessTodoRunner : public TodoCommandRunner {
public:
    process::RunResult run(const std::vector<std::string>& argv,
                           std::chrono::milliseconds timeout) override;
};

// The git side of the automation owner's to-do sync (fix list 41). Until then every
// change ran here one by one, on the request's critical path; now changes are saved in
// Forge's database at once and TodoSyncService hands this class the batch of changes not
// yet in the repo. One sync, in the clone on this machine:
//
//   git -C <clone> fetch origin <branch>
//   git -C <clone> reset --hard origin/<branch>
//   sha256 of <clone>/scripts/todos.py, checked against the trusted list (audit S-01)
//   -- only when there are changes to send, and only a trusted todos.py:
//   <python> -I <clone>/scripts/todos.py apply --file <clone>/.git/forge-todos-batch.json
//   git -C <clone> add state/todos.json
//   git -C <clone> -c user.name=Forge -c user.email=... commit -m "todos: apply N changes from Forge"
//   git -C <clone> push origin HEAD:<branch>
//   --
//   then state/todos.json is read back from the clone (what Forge's rows become).
//
// todos.py apply (the automation repo's Forge contract) applies the changes in order,
// skips one older than the item's last change (newest wins), refuses one that no longer
// fits without failing the rest, and never applies the same op_id twice. So a batch can be
// sent again safely: after a push refused by a newer commit (redone here from the fetch,
// up to kPushAttempts times), and after a push that failed in a way that may have landed
// (a timeout: the error goes back to TodoSyncService, the changes stay queued, the next
// sync sends them again and todos.py answers "already" for any that landed). No change
// is ever counted twice and nothing in Forge is lost.
//
// Any failure resets the clone to origin/<branch> (NF-17) and returns badGateway with a
// plain message; the exit code and stderr go to the log. Forge never writes
// state/todos.json itself. One sync at a time (a mutex), on TodoSyncService's thread.
class AutomationTodoBackend {
public:
    static constexpr int kRunSeconds = 30;       // budget for one sync, every step together
    static constexpr int kResetSeconds = 10;     // the rollback reset after a failure
    static constexpr int kPushAttempts = 3;      // a push refused by a newer commit is redone
    static constexpr const char* kCommitName = "Forge";
    static constexpr const char* kCommitEmail = "forge@users.noreply.github.com";
    static constexpr const char* kBatchFile = ".git/forge-todos-batch.json";

    // What one sync brought back: todos.py apply's results (one per change sent, in
    // order; empty when nothing was sent) and the repo's state/todos.json after it.
    struct SyncOutcome {
        JsonValue results = JsonValue::array();
        JsonValue doc;
        int applied = 0;       // changes todos.py recorded (0 = nothing committed)
        bool pushed = false;
        // Audit S-01: the fetched scripts/todos.py ("" when missing) and whether it is on
        // the trusted list. An untrusted one is never run: nothing is sent, and doc is the
        // repo's list as fetched (plain JSON, read without running anything).
        std::string scriptSha256;
        bool scriptTrusted = true;
        std::string commit;    // origin's commit, filled when the script is untrusted
    };

    AutomationTodoBackend(AutomationTodoConfig config, std::unique_ptr<TodoCommandRunner> runner);
    AutomationTodoBackend(const AutomationTodoBackend&) = delete;
    AutomationTodoBackend& operator=(const AutomationTodoBackend&) = delete;

    // `ops`: todos.py apply's ops array (may be empty: then this only fetches and reads).
    // `approved`: todos.py hashes an admin approved (added to the config's pins).
    // Requires writable().
    SvcResult<SyncOutcome> sync(const JsonValue& ops, const std::vector<std::string>& approved = {});

    const AutomationTodoConfig& config() const { return config_; }

private:
    SvcResult<SyncOutcome> syncLocked(const JsonValue& ops, const std::vector<std::string>& approved);
    std::vector<std::string> gitArgs(bool network) const;
    std::optional<JsonValue> readCloneTodos() const;
    void rollback(const char* step);

    AutomationTodoConfig config_;
    std::unique_ptr<TodoCommandRunner> runner_;
    std::mutex mutex_;  // one sync at a time, whoever calls
};

} // namespace forge
