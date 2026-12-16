#pragma once

#include "Database.h"

#include <map>
#include <set>
#include <string>

namespace forge {

class Migrations {
public:
    Migrations(Database& db, const std::string& migrationsDir);
    ~Migrations() = default;

    void runPending();

    // Public for testability
    std::map<int, std::string> scanMigrationFiles() const;
    std::set<int> getAppliedVersions();

private:
    void ensureMigrationsTable();
    std::string readFile(const std::string& path) const;

    Database& db_;
    std::string migrationsDir_;
};

} // namespace forge
