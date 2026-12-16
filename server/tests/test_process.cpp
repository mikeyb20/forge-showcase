// util/Process: what a child process can see of the server (audit S-01).
#include <catch2/catch_test_macros.hpp>

#include "util/Process.h"

#include <cstdlib>
#include <string>

#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

using namespace forge;

TEST_CASE("Process: a child never inherits forge.env secrets (audit S-01)", "[process]") {
    ::setenv("FORGE_JWT_SECRET", "test-secret-must-not-leak", 1);
    ::setenv("FORGE_DB_PASSWORD", "db-password-must-not-leak", 1);

    auto r = process::run({"env"}, std::chrono::seconds(10), {"GIT_TERMINAL_PROMPT=0"});
    REQUIRE(r.ok());
    CHECK(r.out.find("FORGE_") == std::string::npos);
    CHECK(r.out.find("must-not-leak") == std::string::npos);
    CHECK(r.out.find("GIT_TERMINAL_PROMPT=0") != std::string::npos);
    if (std::getenv("PATH")) CHECK(r.out.find("PATH=") != std::string::npos);

    ::unsetenv("FORGE_JWT_SECRET");
    ::unsetenv("FORGE_DB_PASSWORD");
}

TEST_CASE("Process: extra variables win over passed-through ones", "[process]") {
    auto env = process::childEnvironment({"HOME=/var/lib/forge-test"});
    int homes = 0;
    for (const auto& kv : env) {
        if (kv.rfind("HOME=", 0) == 0) {
            ++homes;
            CHECK(kv == "HOME=/var/lib/forge-test");
        }
    }
    CHECK(homes == 1);
}

namespace {
// Fork, become an ordinary user (the cloud runs tests as root, who can read any /proc entry),
// set dumpable as asked, then let a child of that process try to read its environ.
// Returns 0 when the read worked, 1 when it was refused, other values on setup errors.
int readOwnEnvironAs(uid_t uid, int dumpable) {
    pid_t pid = ::fork();
    if (pid < 0) return 90;
    if (pid == 0) {
        if (::geteuid() == 0 && (::setresgid(uid, uid, uid) != 0 || ::setresuid(uid, uid, uid) != 0)) {
            ::_exit(91);
        }
        if (::prctl(PR_SET_DUMPABLE, dumpable, 0, 0, 0) != 0) ::_exit(92);
        const std::string path = "/proc/" + std::to_string(::getpid()) + "/environ";
        auto r = process::run({"cat", path}, std::chrono::seconds(10));
        ::_exit(r.ok() && !r.out.empty() ? 0 : 1);
    }
    int status = 0;
    ::waitpid(pid, &status, 0);
    return WIFEXITED(status) ? WEXITSTATUS(status) : 99;
}
} // namespace

TEST_CASE("Process: a non-dumpable parent's environ is unreadable to its child (audit S-01)",
          "[process]") {
    const uid_t user = ::geteuid() == 0 ? 65534 : ::geteuid();  // nobody when root
    CHECK(readOwnEnvironAs(user, 1) == 0);  // control: a dumpable parent can be read
    CHECK(readOwnEnvironAs(user, 0) == 1);  // what forge-server does at start
}

TEST_CASE("Process: stdin data reaches the child; stdout is kept up to maxStdout (S-07)",
          "[process]") {
    std::string data(3 * 1024 * 1024, 'x');  // larger than the socket buffers
    for (size_t i = 0; i < data.size(); i += 4096) data[i] = static_cast<char>('a' + i % 26);
    process::RunOptions opts;
    opts.stdinData = data;
    opts.maxStdout = 4 * 1024 * 1024;
    auto r = process::run({"cat"}, std::chrono::seconds(20), opts);
    REQUIRE(r.ok());
    CHECK(r.out == data);

    opts.maxStdout = 1000;
    auto cut = process::run({"cat"}, std::chrono::seconds(20), opts);
    REQUIRE(cut.ok());
    CHECK(cut.out.size() == 1000);
}

TEST_CASE("Process: a child that stops reading stdin doesn't stop the server (S-07)",
          "[process]") {
    std::string data(8 * 1024 * 1024, 'y');
    process::RunOptions opts;
    opts.stdinData = data;
    auto r = process::run({"true"}, std::chrono::seconds(20), opts);  // no SIGPIPE here
    CHECK(r.spawned);
    CHECK(r.exitCode == 0);
}
