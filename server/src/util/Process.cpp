#include "Process.h"

#include "UniqueFd.h"

#include <algorithm>
#include <cerrno>
#include <csignal>
#include <cstring>
#include <thread>

#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

namespace forge::process {

std::vector<std::string> childEnvironment(const std::vector<std::string>& extraEnv,
                                          bool emptyEnv) {
    if (emptyEnv) return extraEnv;
    auto nameOf = [](const std::string& kv) { return kv.substr(0, kv.find('=')); };
    std::vector<std::string> env;
    for (char** e = environ; e && *e; ++e) {
        std::string kv(*e);
        const std::string name = nameOf(kv);
        const bool passed = std::find(std::begin(kPassedEnv), std::end(kPassedEnv), name) !=
                            std::end(kPassedEnv);
        const bool overridden = std::any_of(extraEnv.begin(), extraEnv.end(),
                                            [&](const std::string& x) { return nameOf(x) == name; });
        if (passed && !overridden) env.push_back(std::move(kv));
    }
    env.insert(env.end(), extraEnv.begin(), extraEnv.end());
    return env;
}

int spawn(pid_t& pid, const std::vector<std::string>& args, int stdoutFd, int stderrFd,
          bool newProcessGroup, const std::vector<std::string>& extraEnv, int stdinFd,
          bool emptyEnv) {
    if (args.empty()) return EINVAL;
    SpawnFileActions fa;
    SpawnAttr attr;
    if (!fa.ok || !attr.ok) return ENOMEM;

    if (stdinFd >= 0) {
        posix_spawn_file_actions_adddup2(&fa.fa, stdinFd, STDIN_FILENO);
    } else {
        posix_spawn_file_actions_addopen(&fa.fa, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    }
    if (stdoutFd >= 0) {
        posix_spawn_file_actions_adddup2(&fa.fa, stdoutFd, STDOUT_FILENO);
    } else {
        posix_spawn_file_actions_addopen(&fa.fa, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
    }
    if (stderrFd >= 0) {
        posix_spawn_file_actions_adddup2(&fa.fa, stderrFd, STDERR_FILENO);
    } else {
        posix_spawn_file_actions_addopen(&fa.fa, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
    }
#if defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 34))
    // Don't leak server sockets/files that lack O_CLOEXEC into the child.
    posix_spawn_file_actions_addclosefrom_np(&fa.fa, STDERR_FILENO + 1);
#endif
    // The server ignores SIGPIPE; give the child default dispositions and an empty mask.
    sigset_t defaults;
    sigemptyset(&defaults);
    sigaddset(&defaults, SIGPIPE);
    sigset_t emptyMask;
    sigemptyset(&emptyMask);
    posix_spawnattr_setsigdefault(&attr.attr, &defaults);
    posix_spawnattr_setsigmask(&attr.attr, &emptyMask);
    short flags = POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK;
    if (newProcessGroup) {
        posix_spawnattr_setpgroup(&attr.attr, 0);
        flags |= POSIX_SPAWN_SETPGROUP;
    }
    posix_spawnattr_setflags(&attr.attr, flags);

    std::vector<std::string> argCopy = args;
    std::vector<char*> argv;
    argv.reserve(argCopy.size() + 1);
    for (auto& a : argCopy) argv.push_back(a.data());
    argv.push_back(nullptr);

    // Audit S-01: never hand the server's environment (forge.env secrets) to a child.
    std::vector<std::string> envCopy = childEnvironment(extraEnv, emptyEnv);
    std::vector<char*> envv;
    envv.reserve(envCopy.size() + 1);
    for (auto& kv : envCopy) envv.push_back(kv.data());
    envv.push_back(nullptr);

    return posix_spawnp(&pid, argCopy[0].c_str(), &fa.fa, &attr.attr, argv.data(), envv.data());
}

int waitBlocking(pid_t pid) {
    int status = 0;
    while (true) {
        pid_t r = waitpid(pid, &status, 0);
        if (r == pid) return status;
        if (r < 0 && errno == EINTR) continue;
        return -1;
    }
}

int reap(pid_t pid, std::chrono::milliseconds grace) {
    const auto deadline = std::chrono::steady_clock::now() + grace;
    while (true) {
        int status = 0;
        pid_t r = waitpid(pid, &status, WNOHANG);
        if (r == pid) return status;
        if (r < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (std::chrono::steady_clock::now() >= deadline) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    ::kill(pid, SIGKILL);
    return waitBlocking(pid);
}

RunResult run(const std::vector<std::string>& argv, std::chrono::milliseconds timeout,
              const std::vector<std::string>& extraEnv) {
    RunOptions options;
    options.extraEnv = extraEnv;
    return run(argv, timeout, options);
}

namespace {
// stdin for run(): a socket pair rather than a pipe, so a child that dies before reading
// everything gives EPIPE from send(MSG_NOSIGNAL) instead of a SIGPIPE in the server.
struct StdinFeed {
    UniqueFd parent;  // non-blocking; closed once everything is sent
    UniqueFd child;
    size_t sent = 0;
};

bool openStdinFeed(StdinFeed& feed, std::string& error) {
    int sv[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sv) != 0) {
        error = std::string("socketpair: ") + std::strerror(errno);
        return false;
    }
    feed.parent.reset(sv[0]);
    feed.child.reset(sv[1]);
    shutdown(feed.parent.get(), SHUT_RD);
    shutdown(feed.child.get(), SHUT_WR);
    fcntl(feed.parent.get(), F_SETFL, fcntl(feed.parent.get(), F_GETFL) | O_NONBLOCK);
    return true;
}

// Send what the socket takes now; close our end when done or when the child is gone.
void pumpStdin(StdinFeed& feed, std::string_view data) {
    while (feed.parent && feed.sent < data.size()) {
        ssize_t n = send(feed.parent.get(), data.data() + feed.sent, data.size() - feed.sent,
                         MSG_NOSIGNAL);
        if (n > 0) {
            feed.sent += static_cast<size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN) return;  // EWOULDBLOCK is the same value on Linux
        feed.parent.reset();  // EPIPE / ECONNRESET: the child stopped reading
    }
    feed.parent.reset();
}
} // namespace

RunResult run(const std::vector<std::string>& argv, std::chrono::milliseconds timeout,
              const RunOptions& options) {
    RunResult result;
    int outPipe[2];
    int errPipe[2];
    if (pipe2(outPipe, O_CLOEXEC) != 0) {
        result.error = std::string("pipe2: ") + std::strerror(errno);
        return result;
    }
    UniqueFd outRead(outPipe[0]);
    UniqueFd outWrite(outPipe[1]);
    if (pipe2(errPipe, O_CLOEXEC) != 0) {
        result.error = std::string("pipe2: ") + std::strerror(errno);
        return result;
    }
    UniqueFd errRead(errPipe[0]);
    UniqueFd errWrite(errPipe[1]);
    StdinFeed feed;
    const bool feeding = !options.stdinData.empty();
    if (feeding && !openStdinFeed(feed, result.error)) return result;

    pid_t pid = 0;
    int rc = spawn(pid, argv, outWrite.get(), errWrite.get(), /*newProcessGroup=*/true,
                   options.extraEnv, feeding ? feed.child.get() : -1, options.emptyEnv);
    outWrite.reset();  // parent keeps only the read ends so EOF arrives when the child exits
    errWrite.reset();
    feed.child.reset();
    if (rc != 0) {
        result.error = "spawn " + (argv.empty() ? std::string() : argv[0]) + ": " +
                       std::strerror(rc);
        return result;
    }
    result.spawned = true;
    if (feeding) pumpStdin(feed, options.stdinData);

    const auto deadline = std::chrono::steady_clock::now() + timeout;
    char buf[8192];
    bool outOpen = true;
    bool errOpen = true;
    while (outOpen || errOpen) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) {
            result.timedOut = true;
            break;
        }
        pollfd fds[3] = {{outOpen ? outRead.get() : -1, POLLIN, 0},
                         {errOpen ? errRead.get() : -1, POLLIN, 0},
                         {feed.parent ? feed.parent.get() : -1, POLLOUT, 0}};
        int pr = poll(fds, 3, static_cast<int>(std::min<long long>(remaining, 200)));
        if (pr < 0) {
            if (errno == EINTR) continue;
            result.error = std::string("poll: ") + std::strerror(errno);
            result.timedOut = true;  // treat as fatal: kill below
            break;
        }
        if (pr == 0) continue;
        if (fds[2].fd >= 0 && fds[2].revents != 0) pumpStdin(feed, options.stdinData);
        for (int i = 0; i < 2; ++i) {
            if (fds[i].fd < 0 || !(fds[i].revents & (POLLIN | POLLHUP | POLLERR))) continue;
            ssize_t n = read(fds[i].fd, buf, sizeof(buf));
            if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (n <= 0) {
                (i == 0 ? outOpen : errOpen) = false;
                continue;
            }
            std::string& dst = i == 0 ? result.out : result.err;
            const size_t cap = i == 0 ? options.maxStdout : kMaxCapture;
            if (dst.size() < cap) {
                dst.append(buf, std::min(static_cast<size_t>(n), cap - dst.size()));
            }
        }
    }
    feed.parent.reset();

    int status;
    if (result.timedOut) {
        ::kill(-pid, SIGKILL);  // the whole group: git's ssh too
        ::kill(pid, SIGKILL);
        status = waitBlocking(pid);
        if (result.error.empty()) result.error = "timed out";
    } else {
        // Both pipes closed: the child is exiting. Bounded wait in case it
        // closed them early and kept running.
        auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now());
        status = reap(pid, std::max(left, std::chrono::milliseconds(0)));
        if (status >= 0 && WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL &&
            std::chrono::steady_clock::now() >= deadline) {
            result.timedOut = true;
            result.error = "timed out";
        }
    }
    if (status >= 0 && WIFEXITED(status)) {
        result.exitCode = WEXITSTATUS(status);
    } else if (!result.timedOut && result.error.empty()) {
        result.error = status >= 0 && WIFSIGNALED(status)
                           ? "killed by signal " + std::to_string(WTERMSIG(status))
                           : "wait failed";
    }
    if (result.timedOut) result.exitCode = -1;
    return result;
}

} // namespace forge::process
