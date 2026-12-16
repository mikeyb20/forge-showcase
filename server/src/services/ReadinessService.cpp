#include "ReadinessService.h"

#include "../db/Database.h"
#include "../db/Migrations.h"
#include "../util/Crypto.h"
#include "../util/FileUtil.h"
#include "../util/Logger.h"

#include <algorithm>
#include <filesystem>
#include <system_error>

namespace forge {

ReadinessService::ReadinessService(Database* db, std::string storagePath,
                                   std::set<int> knownMigrations)
    : db_(db)
    , storagePath_(std::move(storagePath))
    , knownMigrations_(std::move(knownMigrations)) {}

std::vector<std::string> ReadinessService::failedChecks() {
    std::vector<std::string> failed;
    if (!checkDb()) failed.emplace_back("db");
    if (!checkStorage()) failed.emplace_back("storage");
    if (!checkMigrations()) failed.emplace_back("migrations");
    return failed;
}

bool ReadinessService::checkDb() {
    // A pool that was never built (no db_connection) has no connection to wait for: answer
    // at once instead of timing out in acquire() on the event loop.
    if (!db_ || !db_->isConnected()) {
        Logger::warn("general", "Readiness: no database", {});
        return false;
    }
    try {
        auto row = db_->queryOne("SELECT 1 AS ok", {});
        if (row && row->getInt("ok") == 1) return true;
        Logger::warn("general", "Readiness: database ping returned no row", {});
    } catch (const std::exception& e) {
        Logger::warn("general", "Readiness: database ping failed", {{"error", std::string(e.what())}});
    }
    return false;
}

bool ReadinessService::checkStorage() {
    // Never create the storage root here: a missing root means the volume is
    // gone, and creating an empty one would hide that.
    std::error_code ec;
    if (!std::filesystem::is_directory(storagePath_, ec)) {
        Logger::warn("general", "Readiness: storage path is not a directory",
                     {{"path", storagePath_}});
        return false;
    }
    const std::string name = "/.readyz-" + Crypto::randomHex(8) + ".tmp";
    const std::string path = FileUtil::sanitizePath(name, storagePath_);
    if (path.empty()) {
        Logger::warn("general", "Readiness: probe path rejected", {{"path", storagePath_}});
        return false;
    }
    static constexpr unsigned char kProbe[] = {'o', 'k', '\n'};
    bool ok = false;
    try {
        ok = FileUtil::writeChunked(path, kProbe, sizeof(kProbe));
    } catch (const std::exception& e) {
        Logger::warn("general", "Readiness: storage probe write threw",
                     {{"error", std::string(e.what())}});
    }
    bool removed = std::filesystem::remove(path, ec);
    if (!ok) {
        Logger::warn("general", "Readiness: storage is not writable", {{"path", storagePath_}});
        return false;
    }
    if (!removed) {
        Logger::warn("general", "Readiness: storage probe could not be removed",
                     {{"path", path}, {"error", ec.message()}});
        return false;
    }
    return true;
}

bool ReadinessService::checkMigrations() {
    if (!db_) return false;
    try {
        Migrations migrations(*db_, "");
        auto applied = migrations.getAppliedVersions();
        std::vector<int> missing;
        std::set_difference(knownMigrations_.begin(), knownMigrations_.end(),
                            applied.begin(), applied.end(), std::back_inserter(missing));
        if (missing.empty()) return true;
        Logger::warn("general", "Readiness: migrations not applied",
                     {{"missing", static_cast<int>(missing.size())},
                      {"first_missing", missing.front()}});
    } catch (const std::exception& e) {
        Logger::warn("general", "Readiness: could not read applied migrations",
                     {{"error", std::string(e.what())}});
    }
    return false;
}

} // namespace forge
