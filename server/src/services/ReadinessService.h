#pragma once

#include <set>
#include <string>
#include <vector>

namespace forge {

class Database;

// Backs GET /readyz: cheap checks that the server can actually do its job.
// Runs on the event loop; every check is bounded (one trivial query, one tiny
// file, one small SELECT), so a watchdog may poll it freely.
class ReadinessService {
public:
    // knownMigrations: versions found in migrations_path at boot (the set the
    // running binary was deployed with). db may be null (degraded mode).
    ReadinessService(Database* db, std::string storagePath, std::set<int> knownMigrations);

    // Names of failed checks, in order: "db", "storage", "migrations".
    // Empty means ready. Failure details go to the log, never to the caller.
    std::vector<std::string> failedChecks();

    bool checkDb();
    bool checkStorage();
    bool checkMigrations();

private:
    Database* db_;
    std::string storagePath_;
    std::set<int> knownMigrations_;
};

} // namespace forge
