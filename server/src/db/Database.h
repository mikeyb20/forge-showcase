#pragma once

#include "../util/Config.h"
#include "../util/Json.h"
#include "../util/Result.h"

#include <condition_variable>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

// Forward-declare libpq types to avoid exposing libpq-fe.h in the header
typedef struct pg_conn PGconn;
typedef struct pg_result PGresult;

// Forward-declare PQclear for the deleter
extern "C" void PQclear(PGresult* res);

namespace forge {

// RAII wrapper for PGresult* — calls PQclear on destruction
struct PgResultDeleter {
    void operator()(PGresult* res) const { if (res) PQclear(res); }
};
using PgResultGuard = std::unique_ptr<PGresult, PgResultDeleter>;

// ─── Row ────────────────────────────────────────────────────

class Row {
public:
    std::unordered_map<std::string, std::string> columns;
    std::unordered_set<std::string> nullFields;

    std::string get(std::string_view name) const;
    int getInt(std::string_view name) const;
    int64_t getInt64(std::string_view name) const;
    bool getBool(std::string_view name) const;
    bool isNull(std::string_view name) const;
    std::optional<std::string> getOptional(std::string_view name) const;

    // Null-safe JSON: returns nullptr JsonValue if field is null, else string value
    JsonValue getAsJson(std::string_view name) const;
    // Null-safe JSON for int fields
    JsonValue getIntAsJson(std::string_view name) const;
};

// ─── ConnectionGuard ────────────────────────────────────────

class Database;

class ConnectionGuard {
public:
    ConnectionGuard(Database& db, PGconn* conn);
    ~ConnectionGuard();

    ConnectionGuard(const ConnectionGuard&) = delete;
    ConnectionGuard& operator=(const ConnectionGuard&) = delete;

    ConnectionGuard(ConnectionGuard&& other) noexcept;
    ConnectionGuard& operator=(ConnectionGuard&& other) noexcept;

    PGconn* get() const { return conn_; }
    explicit operator bool() const { return conn_ != nullptr; }

private:
    Database* db_;
    PGconn* conn_;
};

// ─── Transaction ────────────────────────────────────────────

class Transaction {
public:
    Transaction(ConnectionGuard guard, Database& db);
    ~Transaction();

    Transaction(const Transaction&) = delete;
    Transaction& operator=(const Transaction&) = delete;
    Transaction(Transaction&& other) noexcept;
    Transaction& operator=(Transaction&& other) noexcept;

    Result<void> commit();
    Result<void> rollback();

    std::vector<Row> query(const std::string& sql,
                           const std::vector<std::string>& params = {});
    int execute(const std::string& sql,
                const std::vector<std::string>& params = {});

private:
    void rollbackIfNeeded();
    ConnectionGuard guard_;
    Database* db_;
    bool active_ = true;
    bool committed_ = false;
};

// ─── Database ───────────────────────────────────────────────

class Database {
    friend class Transaction;

public:
    explicit Database(const Config& config);
    ~Database();

    Database(const Database&) = delete;
    Database& operator=(const Database&) = delete;

    // Pool management
    ConnectionGuard acquire();
    void release(PGconn* conn);
    bool isConnected() const;
    size_t poolSize() const;

    // Query execution (all parameterized via PQexecParams)
    std::vector<Row> query(const std::string& sql,
                           const std::vector<std::string>& params = {});
    std::optional<Row> queryOne(const std::string& sql,
                                const std::vector<std::string>& params = {});
    int execute(const std::string& sql,
                const std::vector<std::string>& params = {});

    // Hot queries (fix-list item 21, 1h): the same as query()/queryOne(), but the statement
    // is prepared once per pooled connection under `name` and then run with PQexecPrepared,
    // so Postgres skips parsing and planning on every call. `name` must always go with the
    // same `sql` (use a constant per call site). A connection that was reset or replaced
    // prepares again; a server that lost the statement (26000) is prepared again once.
    std::vector<Row> queryPrepared(const std::string& name, const std::string& sql,
                                   const std::vector<std::string>& params = {});
    std::optional<Row> queryOnePrepared(const std::string& name, const std::string& sql,
                                        const std::vector<std::string>& params = {});

    // Raw execution for migrations (uses PQexec, supports multi-statement)
    bool executeRaw(const std::string& sql);

    // Transaction support
    Result<Transaction> beginTransaction();

private:
    // Shared parameter execution — used by query, execute, queryOn, executeOn
    PgResultGuard execParams(PGconn* conn, const std::string& sql,
                             const std::vector<std::string>& params);

    // Query on a specific connection (used by Transaction)
    std::vector<Row> queryOn(PGconn* conn, const std::string& sql,
                             const std::vector<std::string>& params = {});
    int executeOn(PGconn* conn, const std::string& sql,
                  const std::vector<std::string>& params = {});

    PgResultGuard execPrepared(PGconn* conn, const std::string& name, const std::string& sql,
                               const std::vector<std::string>& params);
    bool isPrepared(PGconn* conn, const std::string& name);
    void markPrepared(PGconn* conn, const std::string& name);
    // A connection reset, replaced or closed has no prepared statements any more.
    void forgetPrepared(PGconn* conn);

    PGconn* createConnection();
    bool validateConnection(PGconn* conn);
    static void checkResultStatus(PGresult* res, PGconn* conn, const char* operation);
    std::vector<Row> extractRows(const PgResultGuard& result);

    std::string connectionString_;
    int poolSizeTarget_;
    int acquireTimeoutMs_;
    int slowQueryMs_;

    std::vector<PGconn*> pool_;
    std::mutex preparedMutex_;
    std::unordered_map<PGconn*, std::unordered_set<std::string>> prepared_;
    mutable std::mutex mutex_;
    std::condition_variable cv_;
    bool initialized_ = false;
};

} // namespace forge
