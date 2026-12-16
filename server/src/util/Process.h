#pragma once

#include <chrono>
#include <string>
#include <string_view>
#include <vector>

#include <spawn.h>
#include <sys/types.h>

namespace forge::process {

// The one process-spawning helper (posix_spawnp, never a shell). Used by the
// visual-track ffmpeg decoder and by the to-do runner for git and todos.py.
// Blocking: call it from a worker thread, never from the event loop.

// RAII wrappers so every exit path frees the spawn structures.
struct SpawnFileActions {
    posix_spawn_file_actions_t fa{};
    bool ok = false;
    SpawnFileActions() { ok = posix_spawn_file_actions_init(&fa) == 0; }
    ~SpawnFileActions() { if (ok) posix_spawn_file_actions_destroy(&fa); }
    SpawnFileActions(const SpawnFileActions&) = delete;
    SpawnFileActions& operator=(const SpawnFileActions&) = delete;
};
struct SpawnAttr {
    posix_spawnattr_t attr{};
    bool ok = false;
    SpawnAttr() { ok = posix_spawnattr_init(&attr) == 0; }
    ~SpawnAttr() { if (ok) posix_spawnattr_destroy(&attr); }
    SpawnAttr(const SpawnAttr&) = delete;
    SpawnAttr& operator=(const SpawnAttr&) = delete;
};

// Spawn argv[0] (looked up on PATH) with argv as its argument list. stdin, stdout
// and stderr come from the given fds, or /dev/null when -1.
// Other descriptors are closed in the child (glibc 2.34+), SIGPIPE is reset to
// default and the signal mask emptied. newProcessGroup puts the child in its
// own group so killGroup() also stops what it started (git starts ssh).
// The child's environment is only kPassedEnv taken from the server's, plus `extraEnv`
// ("NAME=value", which wins on a clash). Nothing else is inherited, so forge.env
// secrets (FORGE_JWT_SECRET, the DB password, API keys) never reach git, python or
// ffmpeg (audit S-01). With emptyEnv the child gets only `extraEnv` (forge-image-helper,
// audit S-07).
// Returns 0 and sets `pid`, or the errno from posix_spawnp.
int spawn(pid_t& pid, const std::vector<std::string>& argv, int stdoutFd, int stderrFd,
          bool newProcessGroup = false, const std::vector<std::string>& extraEnv = {},
          int stdinFd = -1, bool emptyEnv = false);

// Variables a child may inherit from the server. Everything else is dropped.
inline constexpr const char* kPassedEnv[] = {"PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE",
                                             "TZ", "TMPDIR"};

// The environment spawn() gives a child (exposed for tests).
std::vector<std::string> childEnvironment(const std::vector<std::string>& extraEnv,
                                          bool emptyEnv = false);

// Blocking waitpid, retrying on EINTR. Returns the wait status, or -1 on error.
int waitBlocking(pid_t pid);

// Reap `pid` without trusting it to exit: poll with WNOHANG until `grace`
// passes, then SIGKILL and do a final (now bounded) blocking wait.
// Returns the wait status, or -1 on error.
int reap(pid_t pid, std::chrono::milliseconds grace);

struct RunResult {
    bool spawned = false;     // false: could not start (see error)
    bool timedOut = false;    // killed at the time limit
    int exitCode = -1;        // exit status when the child exited normally, else -1
    std::string out;          // stdout, first kMaxCapture bytes
    std::string err;          // stderr, first kMaxCapture bytes
    std::string error;        // why it could not start, or how it ended abnormally

    bool ok() const { return spawned && !timedOut && exitCode == 0; }
};

// Output kept per stream; anything past it is read and dropped.
constexpr size_t kMaxCapture = 64 * 1024;

struct RunOptions {
    std::vector<std::string> extraEnv;  // "NAME=value", added to the child's environment
    bool emptyEnv = false;              // pass nothing from the server's environment
    std::string_view stdinData;         // written to the child's stdin, then EOF
    size_t maxStdout = kMaxCapture;     // stdout kept; the rest is read and dropped
};

// Run argv to completion (or until `timeout`, when the child's whole process
// group is killed) and capture its output.
RunResult run(const std::vector<std::string>& argv, std::chrono::milliseconds timeout,
              const std::vector<std::string>& extraEnv = {});
RunResult run(const std::vector<std::string>& argv, std::chrono::milliseconds timeout,
              const RunOptions& options);

} // namespace forge::process
