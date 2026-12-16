#include "Database.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <libpq-fe.h>

#include <chrono>
#include <stdexcept>

namespace forge {

// ─── Row ────────────────────────────────────────────────────

std::string Row::get(std::string_view name) const {
    auto it = columns.find(std::string(name));
    if (it == columns.end()) {
        throw std::runtime_error("Column not found: " + std::string(name));
    }
    return it->second;
}

int Row::getInt(std::string_view name) const {
    auto val = StringUtil::toInt(get(name));
    if (!val) throw std::runtime_error("Invalid integer in column: " + std::string(name));
    return *val;
}

int64_t Row::getInt64(std::string_view name) const {
    auto val = StringUtil::toInt64(get(name));
    if (!val) throw std::runtime_error("Invalid integer in column: " + std::string(name));
    return *val;
}

bool Row::getBool(std::string_view name) const {
    const std::string& val = get(name);
    return val == "t" || val == "true" || val == "1";
}

bool Row::isNull(std::string_view name) const {
    return nullFields.count(std::string(name)) > 0;
}

std::optional<std::string> Row::getOptional(std::string_view name) const {
    if (isNull(name)) return std::nullopt;
    return get(name);
}

JsonValue Row::getAsJson(std::string_view name) const {
    if (isNull(name)) return JsonValue(nullptr);
    return JsonValue(get(name));
}

JsonValue Row::getIntAsJson(std::string_view name) const {
    if (isNull(name)) return JsonValue(nullptr);
    return JsonValue(getInt(name));
}

// ─── ConnectionGuard ────────────────────────────────────────

ConnectionGuard::ConnectionGuard(Database& db, PGconn* conn)
    : db_(&db), conn_(conn) {}

ConnectionGuard::~ConnectionGuard() {
    if (conn_) {
        db_->release(conn_);
    }
}

ConnectionGuard::ConnectionGuard(ConnectionGuard&& other) noexcept
    : db_(other.db_), conn_(other.conn_) {
    other.conn_ = nullptr;
}

ConnectionGuard& ConnectionGuard::operator=(ConnectionGuard&& other) noexcept {
    if (this != &other) {
        if (conn_) {
            db_->release(conn_);
        }
        db_ = other.db_;
        conn_ = other.conn_;
        other.conn_ = nullptr;
    }
    return *this;
}

// ─── Database ───────────────────────────────────────────────

Database::Database(const Config& config)
    : connectionString_(config.get("db_connection"))
    , poolSizeTarget_(config.getInt("db_pool_size", 5))
    , acquireTimeoutMs_(config.getInt("db_acquire_timeout_ms", 5000))
    , slowQueryMs_(config.getInt("log_slow_query_ms", 100)) {

    if (connectionString_.empty()) {
        Logger::warn("db", "No db_connection configured, database disabled", {});
        return;
    }

    int created = 0;
    for (int i = 0; i < poolSizeTarget_; ++i) {
        PGconn* conn = createConnection();
        if (conn) {
            pool_.push_back(conn);
            ++created;
        }
    }

    if (created == 0) {
        Logger::error("db", "Failed to create any database connections",
                      {{"pool_size_target", poolSizeTarget_}});
        return;
    }

    initialized_ = true;
    Logger::info("db", "Database pool initialized",
                 {{"connections", created}, {"target", poolSizeTarget_}});
}

Database::~Database() {
    std::lock_guard<std::mutex> lock(mutex_);
    for (PGconn* conn : pool_) {
        PQfinish(conn);
    }
    pool_.clear();
    std::lock_guard<std::mutex> plock(preparedMutex_);
    prepared_.clear();
}

PGconn* Database::createConnection() {
    PGconn* conn = PQconnectdb(connectionString_.c_str());
    if (PQstatus(conn) != CONNECTION_OK) {
        Logger::error("db", "Database connection failed",
                      {{"error", std::string(PQerrorMessage(conn))}});
        PQfinish(conn);
        return nullptr;
    }
    return conn;
}

bool Database::validateConnection(PGconn* conn) {
    if (PQstatus(conn) == CONNECTION_OK) {
        return true;
    }

    Logger::warn("db", "Database connection lost, attempting reset", {});
    forgetPrepared(conn);  // a reset session has no prepared statements
    PQreset(conn);

    if (PQstatus(conn) == CONNECTION_OK) {
        Logger::info("db", "Database connection reset successful", {});
        return true;
    }

    return false;
}

ConnectionGuard Database::acquire() {
    std::unique_lock<std::mutex> lock(mutex_);

    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(acquireTimeoutMs_);

    while (pool_.empty()) {
        if (cv_.wait_until(lock, deadline) == std::cv_status::timeout) {
            Logger::warn("db", "Database pool exhausted, acquire timed out",
                         {{"timeout_ms", acquireTimeoutMs_}});
            return ConnectionGuard(*this, nullptr);
        }
    }

    PGconn* conn = pool_.back();
    pool_.pop_back();
    lock.unlock();

    if (!validateConnection(conn)) {
        Logger::warn("db", "Connection validation failed, creating fresh connection", {});
        PGconn* fresh = createConnection();
        if (!fresh) {
            // E7: keep the broken connection in the pool (the next acquire PQresets it).
            // Dropping it shrank the pool on every query during an outage, until no
            // connection was left and the server never recovered.
            Logger::error("db", "Failed to create replacement connection", {});
            release(conn);
            return ConnectionGuard(*this, nullptr);
        }
        forgetPrepared(conn);  // the allocator may hand this address to the new one
        PQfinish(conn);
        conn = fresh;
    }

    return ConnectionGuard(*this, conn);
}

void Database::release(PGconn* conn) {
    if (!conn) return;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        pool_.push_back(conn);
    }
    cv_.notify_one();
}

bool Database::isConnected() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return initialized_;
}

size_t Database::poolSize() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return pool_.size();
}

std::vector<Row> Database::extractRows(const PgResultGuard& res) {
    int numRows = PQntuples(res.get());
    int numCols = PQnfields(res.get());

    std::vector<Row> rows;
    rows.reserve(static_cast<size_t>(numRows));

    for (int r = 0; r < numRows; ++r) {
        Row row;
        for (int c = 0; c < numCols; ++c) {
            std::string colName = PQfname(res.get(), c);
            if (PQgetisnull(res.get(), r, c)) {
                row.columns[colName] = "";
                row.nullFields.insert(colName);
            } else {
                row.columns[colName] = std::string(PQgetvalue(res.get(), r, c));
            }
        }
        rows.push_back(std::move(row));
    }

    return rows;
}

// ─── Shared execution helper ─────────────────────────────────

PgResultGuard Database::execParams(PGconn* conn, const std::string& sql,
                                    const std::vector<std::string>& params) {
    int nParams = static_cast<int>(params.size());
    std::vector<const char*> paramValues;
    paramValues.reserve(params.size());
    for (const auto& p : params) {
        paramValues.push_back(p.c_str());
    }

    auto start = std::chrono::steady_clock::now();

    PgResultGuard res(PQexecParams(conn, sql.c_str(),
                                    nParams, nullptr,
                                    paramValues.empty() ? nullptr : paramValues.data(),
                                    nullptr, nullptr, 0));

    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start).count();

    if (elapsed > slowQueryMs_) {
        // Log query length and duration but not SQL text (security)
        Logger::warn("db", "Slow query detected",
                     {{"query_length", static_cast<int>(sql.size())},
                      {"param_count", nParams},
                      {"duration_ms", static_cast<int>(elapsed)}});
    }

    return res;
}

// ─── Prepared hot queries (item 21, 1h) ──────────────────────

bool Database::isPrepared(PGconn* conn, const std::string& name) {
    std::lock_guard<std::mutex> lock(preparedMutex_);
    auto it = prepared_.find(conn);
    return it != prepared_.end() && it->second.count(name) > 0;
}

void Database::markPrepared(PGconn* conn, const std::string& name) {
    std::lock_guard<std::mutex> lock(preparedMutex_);
    prepared_[conn].insert(name);
}

void Database::forgetPrepared(PGconn* conn) {
    std::lock_guard<std::mutex> lock(preparedMutex_);
    prepared_.erase(conn);
}

PgResultGuard Database::execPrepared(PGconn* conn, const std::string& name,
                                     const std::string& sql,
                                     const std::vector<std::string>& params) {
    int nParams = static_cast<int>(params.size());
    std::vector<const char*> paramValues;
    paramValues.reserve(params.size());
    for (const auto& p : params) paramValues.push_back(p.c_str());

    auto prepare = [&]() {
        PgResultGuard prep(PQprepare(conn, name.c_str(), sql.c_str(), nParams, nullptr));
        if (PQresultStatus(prep.get()) != PGRES_COMMAND_OK) {
            const char* state = PQresultErrorField(prep.get(), PG_DIAG_SQLSTATE);
            // 42P05: already there (e.g. our record was lost); usable as is.
            if (!(state && std::string(state) == "42P05")) {
                throw std::runtime_error("Prepare failed: " + std::string(PQerrorMessage(conn)));
            }
        }
        markPrepared(conn, name);
    };

    auto start = std::chrono::steady_clock::now();
    if (!isPrepared(conn, name)) prepare();
    auto run = [&]() {
        return PgResultGuard(PQexecPrepared(conn, name.c_str(), nParams,
                                            paramValues.empty() ? nullptr : paramValues.data(),
                                            nullptr, nullptr, 0));
    };
    PgResultGuard res = run();
    if (PQresultStatus(res.get()) == PGRES_FATAL_ERROR) {
        const char* state = PQresultErrorField(res.get(), PG_DIAG_SQLSTATE);
        if (state && std::string(state) == "26000") {  // statement gone (DISCARD ALL, etc.)
            forgetPrepared(conn);
            prepare();
            res = run();
        }
    }

    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start).count();
    if (elapsed > slowQueryMs_) {
        Logger::warn("db", "Slow query detected",
                     {{"statement", name}, {"param_count", nParams},
                      {"duration_ms", static_cast<int>(elapsed)}});
    }
    return res;
}

std::vector<Row> Database::queryPrepared(const std::string& name, const std::string& sql,
                                         const std::vector<std::string>& params) {
    auto guard = acquire();
    if (!guard) {
        throw std::runtime_error("Failed to acquire database connection");
    }
    auto res = execPrepared(guard.get(), name, sql, params);
    checkResultStatus(res.get(), guard.get(), "Query");
    return extractRows(res);
}

std::optional<Row> Database::queryOnePrepared(const std::string& name, const std::string& sql,
                                              const std::vector<std::string>& params) {
    auto rows = queryPrepared(name, sql, params);
    if (rows.empty()) return std::nullopt;
    return std::move(rows[0]);
}

// ─── Public query methods ────────────────────────────────────

std::vector<Row> Database::query(const std::string& sql,
                                  const std::vector<std::string>& params) {
    auto guard = acquire();
    if (!guard) {
        throw std::runtime_error("Failed to acquire database connection");
    }
    return queryOn(guard.get(), sql, params);
}

std::optional<Row> Database::queryOne(const std::string& sql,
                                       const std::vector<std::string>& params) {
    auto rows = query(sql, params);
    if (rows.empty()) return std::nullopt;
    return std::move(rows[0]);
}

int Database::execute(const std::string& sql,
                       const std::vector<std::string>& params) {
    auto guard = acquire();
    if (!guard) {
        throw std::runtime_error("Failed to acquire database connection");
    }
    return executeOn(guard.get(), sql, params);
}

Result<Transaction> Database::beginTransaction() {
    auto guard = acquire();
    if (!guard) {
        return Result<Transaction>::err("Failed to acquire database connection");
    }

    PgResultGuard res(PQexec(guard.get(), "BEGIN"));
    ExecStatusType status = PQresultStatus(res.get());

    if (status != PGRES_COMMAND_OK) {
        return Result<Transaction>::err("Failed to begin transaction");
    }

    return Result<Transaction>::ok(Transaction(std::move(guard), *this));
}

// ─── Private connection-specific methods ─────────────────────

void Database::checkResultStatus(PGresult* res, PGconn* conn, const char* operation) {
    ExecStatusType status = PQresultStatus(res);
    if (status != PGRES_TUPLES_OK && status != PGRES_COMMAND_OK) {
        std::string error = PQerrorMessage(conn);
        throw std::runtime_error(std::string(operation) + " failed: " + error);
    }
}

std::vector<Row> Database::queryOn(PGconn* conn, const std::string& sql,
                                    const std::vector<std::string>& params) {
    auto res = execParams(conn, sql, params);
    checkResultStatus(res.get(), conn, "Query");
    return extractRows(res);
}

int Database::executeOn(PGconn* conn, const std::string& sql,
                         const std::vector<std::string>& params) {
    auto res = execParams(conn, sql, params);
    checkResultStatus(res.get(), conn, "Execute");

    const char* affected = PQcmdTuples(res.get());
    int count = 0;
    if (affected && affected[0] != '\0') {
        count = StringUtil::toInt(std::string(affected)).value_or(0);
    }
    return count;
}

// ─── Transaction ────────────────────────────────────────────

Transaction::Transaction(ConnectionGuard guard, Database& db)
    : guard_(std::move(guard)), db_(&db) {}

Transaction::~Transaction() {
    rollbackIfNeeded();
}

void Transaction::rollbackIfNeeded() {
    if (active_ && !committed_) {
        PgResultGuard res(PQexec(guard_.get(), "ROLLBACK"));
        if (PQresultStatus(res.get()) != PGRES_COMMAND_OK) {
            Logger::warn("db", "Auto-rollback failed",
                         {{"error", std::string(PQerrorMessage(guard_.get()))}});
        }
    }
}

Transaction::Transaction(Transaction&& other) noexcept
    : guard_(std::move(other.guard_)), db_(other.db_),
      active_(other.active_), committed_(other.committed_) {
    other.active_ = false;
}

Transaction& Transaction::operator=(Transaction&& other) noexcept {
    if (this != &other) {
        rollbackIfNeeded();
        guard_ = std::move(other.guard_);
        db_ = other.db_;
        active_ = other.active_;
        committed_ = other.committed_;
        other.active_ = false;
    }
    return *this;
}

Result<void> Transaction::commit() {
    if (!active_) return Result<void>::err("Transaction not active");
    PgResultGuard res(PQexec(guard_.get(), "COMMIT"));
    ExecStatusType status = PQresultStatus(res.get());
    if (status != PGRES_COMMAND_OK) {
        return Result<void>::err("COMMIT failed");
    }
    committed_ = true;
    active_ = false;
    return Result<void>::ok();
}

Result<void> Transaction::rollback() {
    if (!active_) return Result<void>::err("Transaction not active");
    PgResultGuard res(PQexec(guard_.get(), "ROLLBACK"));
    ExecStatusType status = PQresultStatus(res.get());
    active_ = false;
    if (status != PGRES_COMMAND_OK) {
        return Result<void>::err("ROLLBACK failed");
    }
    return Result<void>::ok();
}

std::vector<Row> Transaction::query(const std::string& sql,
                                     const std::vector<std::string>& params) {
    return db_->queryOn(guard_.get(), sql, params);
}

int Transaction::execute(const std::string& sql,
                          const std::vector<std::string>& params) {
    return db_->executeOn(guard_.get(), sql, params);
}

bool Database::executeRaw(const std::string& sql) {
    auto guard = acquire();
    if (!guard) {
        return false;
    }

    PgResultGuard res(PQexec(guard.get(), sql.c_str()));

    ExecStatusType status = PQresultStatus(res.get());
    bool ok = (status == PGRES_COMMAND_OK || status == PGRES_TUPLES_OK);

    if (!ok) {
        Logger::error("db", "executeRaw failed",
                      {{"error", std::string(PQerrorMessage(guard.get()))}});
    }

    return ok;
}

} // namespace forge
