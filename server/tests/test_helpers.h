#pragma once

#include <string>

#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"

namespace forge::test {

// ─── Crypto init singleton ──────────────────────────────────

inline void ensureCryptoInit() {
    static const bool initialized = [] {
        Crypto::init();
        return true;
    }();
    (void)initialized;
}

// ─── DB connection helpers ──────────────────────────────────

inline const std::string TEST_DB_CONN =
    "host=localhost port=5432 dbname=forge user=forge password=forge_dev_password";

inline bool canConnectToTestDb() {
    try {
        Config config;
        config.set("db_connection", TEST_DB_CONN);
        config.set("db_pool_size", "1");
        Database db(config);
        return db.isConnected();
    } catch (...) {
        return false;
    }
}

// ─── Config factories ───────────────────────────────────────

inline Config makeTestDbConfig(int poolSize = 1) {
    Config config;
    config.set("db_connection", TEST_DB_CONN);
    config.set("db_pool_size", std::to_string(poolSize));
    return config;
}

inline Config makeAuthTestConfig(const std::string& jwtSecret = "test_jwt_secret",
                                 int accessTtl = 900,
                                 int refreshTtl = 604800,
                                 int poolSize = 2) {
    Config config = makeTestDbConfig(poolSize);
    config.set("jwt_secret", jwtSecret);
    config.set("jwt_access_ttl_seconds", std::to_string(accessTtl));
    config.set("jwt_refresh_ttl_seconds", std::to_string(refreshTtl));
    return config;
}

} // namespace forge::test
