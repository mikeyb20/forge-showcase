#include "core/Server.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Logger.h"

#include <cstdlib>
#include <cstring>
#include <string>

#include <sys/prctl.h>

int main(int argc, char* argv[]) {
    // Audit S-01: not dumpable, so another process of the same user (git, python, ffmpeg
    // that Forge starts) can't read /proc/<pid>/environ or memory, where forge.env's secrets
    // live. Also means no core dumps.
    const bool notDumpable = ::prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) == 0;

    // Config path resolution: --config <path> > FORGE_CONFIG env > the
    // dev default (relative to server/build). The container sets FORGE_CONFIG.
    std::string configPath = "../config/server.conf";
    if (const char* env = std::getenv("FORGE_CONFIG")) configPath = env;
    const char* portOverride = nullptr;
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--config") == 0 && i + 1 < argc) {
            configPath = argv[++i];
        } else if (std::strcmp(argv[i], "--port") == 0 && i + 1 < argc) {
            portOverride = argv[++i];
        } else if (argv[i][0] != '-' && portOverride == nullptr) {
            // Legacy: a bare positional arg is a port override.
            portOverride = argv[i];
        }
    }

    auto config = forge::Config::load(configPath);
    forge::Logger::setLevel(
        forge::Logger::levelFromString(config.get("log_level", "info")));
    forge::Logger::setEnabledCategories(config.get("log_categories", "all"));
    std::string logFile = config.get("log_file", "");
    if (!logFile.empty()) forge::Logger::setOutputFile(logFile);
    // Batch INFO/DEBUG writes (WARN and ERROR still go out at once); see Logger::emit.
    forge::Logger::setBuffered(config.getBool("log_buffered", true));
    if (!notDumpable) {
        forge::Logger::warn("server", "Could not mark the process non-dumpable (prctl)", {});
    }

    if (portOverride) config.set("port", portOverride);

    // Fail fast on a security-critical misconfiguration (empty jwt_secret,
    // bad mode, or an unsafe CORS origin in production) rather than starting
    // in a silently-degraded state.
    try {
        forge::validateStartupConfig(config);
    } catch (const std::exception& e) {
        forge::Logger::error("config",
            std::string("Fatal configuration error: ") + e.what(), {});
        return 1;
    }

    forge::Crypto::init();

    forge::Server server(config);
    const bool ok = server.run();
    forge::Logger::flush();
    // E7: a failed start (database unreachable) exits 1 so systemd restarts Forge.
    return ok ? 0 : 1;
}
