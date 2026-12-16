#include "Migrations.h"
#include "../util/Logger.h"

#include <filesystem>
#include <fstream>
#include <regex>
#include <sstream>
#include <stdexcept>

namespace forge {

Migrations::Migrations(Database& db, const std::string& migrationsDir)
    : db_(db)
    , migrationsDir_(migrationsDir) {}

void Migrations::runPending() {
    ensureMigrationsTable();

    auto applied = getAppliedVersions();
    auto available = scanMigrationFiles();

    int appliedCount = 0;

    for (const auto& [version, filename] : available) {
        if (applied.count(version)) continue;

        Logger::info("db", "Applying migration", {{"version", version}, {"file", filename}});

        std::string sql = readFile(migrationsDir_ + "/" + filename);

        bool ok = db_.executeRaw(sql);
        if (!ok) {
            throw std::runtime_error("Migration failed: " + filename);
        }

        db_.execute(
            "INSERT INTO schema_migrations (version, name) VALUES ($1, $2) "
            "ON CONFLICT (version) DO NOTHING",
            {std::to_string(version), filename});

        appliedCount++;
    }

    Logger::info("db", "Migrations complete",
                 {{"applied", appliedCount},
                  {"total_available", static_cast<int>(available.size())}});
}

std::map<int, std::string> Migrations::scanMigrationFiles() const {
    std::map<int, std::string> result;

    if (!std::filesystem::exists(migrationsDir_) ||
        !std::filesystem::is_directory(migrationsDir_)) {
        Logger::warn("db", "Migrations directory not found", {{"path", migrationsDir_}});
        return result;
    }

    std::regex pattern(R"(^(\d+)_.+\.sql$)");

    for (const auto& entry : std::filesystem::directory_iterator(migrationsDir_)) {
        if (!entry.is_regular_file()) continue;

        std::string filename = entry.path().filename().string();
        std::smatch match;

        if (!std::regex_match(filename, match, pattern)) continue;

        int version;
        try {
            version = std::stoi(match[1].str());
        } catch (const std::invalid_argument&) {
            continue;
        } catch (const std::out_of_range&) {
            continue;
        }

        if (version <= 0) continue;

        if (result.count(version)) {
            throw std::runtime_error(
                "Duplicate migration version " + std::to_string(version) +
                ": " + result[version] + " and " + filename);
        }

        result[version] = filename;
    }

    return result;
}

std::set<int> Migrations::getAppliedVersions() {
    std::set<int> versions;
    auto rows = db_.query("SELECT version FROM schema_migrations ORDER BY version", {});
    for (const auto& row : rows) {
        versions.insert(row.getInt("version"));
    }
    return versions;
}

void Migrations::ensureMigrationsTable() {
    db_.executeRaw(
        "CREATE TABLE IF NOT EXISTS schema_migrations ("
        "    version INTEGER PRIMARY KEY,"
        "    name VARCHAR(255) NOT NULL,"
        "    applied_at TIMESTAMPTZ DEFAULT NOW()"
        ")");
}

std::string Migrations::readFile(const std::string& path) const {
    std::ifstream file(path);
    if (!file.is_open()) {
        throw std::runtime_error("Cannot open migration file: " + path);
    }
    std::ostringstream ss;
    ss << file.rdbuf();
    return ss.str();
}

} // namespace forge
