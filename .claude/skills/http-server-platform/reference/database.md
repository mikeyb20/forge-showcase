# Database Reference

## PostgreSQL Connection Pool

```cpp
class Database {
public:
    Database(const Config& config)
        : host_(config.get("db_host", "localhost"))
        , port_(config.getInt("db_port", 5432))
        , dbName_(config.get("db_name", "forge"))
        , user_(config.get("db_user", "forge"))
        , password_(config.get("db_password"))
        , poolSize_(config.getInt("db_pool_size", 10))
    {
        // Initialize connection pool
        for (int i = 0; i < poolSize_; ++i) {
            auto conn = createConnection();
            if (conn) pool_.push_back(conn);
        }
        if (pool_.empty()) {
            throw std::runtime_error("Failed to create any database connections");
        }
        Logger::info("Database pool initialized", {{"size", pool_.size()}});
    }

    ~Database() {
        for (auto conn : pool_) {
            PQfinish(conn);
        }
    }

    // Acquire a connection from the pool (blocks if none available)
    PGconn* acquire() {
        std::unique_lock<std::mutex> lock(mutex_);
        cv_.wait(lock, [this] { return !pool_.empty(); });
        auto conn = pool_.back();
        pool_.pop_back();

        // Verify connection is still alive
        if (PQstatus(conn) != CONNECTION_OK) {
            PQreset(conn);
            if (PQstatus(conn) != CONNECTION_OK) {
                Logger::error("Failed to reset database connection");
                // Try to create a new one
                conn = createConnection();
            }
        }

        return conn;
    }

    // Return a connection to the pool
    void release(PGconn* conn) {
        std::lock_guard<std::mutex> lock(mutex_);
        pool_.push_back(conn);
        cv_.notify_one();
    }

private:
    PGconn* createConnection() {
        std::string connStr = "host=" + host_
                            + " port=" + std::to_string(port_)
                            + " dbname=" + dbName_
                            + " user=" + user_
                            + " password=" + password_;
        PGconn* conn = PQconnectdb(connStr.c_str());
        if (PQstatus(conn) != CONNECTION_OK) {
            Logger::error("DB connection failed", {{"error", PQerrorMessage(conn)}});
            PQfinish(conn);
            return nullptr;
        }
        return conn;
    }

    std::string host_, dbName_, user_, password_;
    int port_, poolSize_;
    std::vector<PGconn*> pool_;
    std::mutex mutex_;
    std::condition_variable cv_;
};
```

### ConnectionGuard (RAII)

```cpp
class ConnectionGuard {
public:
    ConnectionGuard(Database& db) : db_(db), conn_(db.acquire()) {}
    ~ConnectionGuard() { db_.release(conn_); }
    ConnectionGuard(const ConnectionGuard&) = delete;
    ConnectionGuard& operator=(const ConnectionGuard&) = delete;
    PGconn* get() { return conn_; }
    PGconn* operator->() { return conn_; }
private:
    Database& db_;
    PGconn* conn_;
};
```

## Parameterized Query Execution

**CRITICAL: NEVER concatenate user input into SQL. Always use `PQexecParams`.**

```cpp
struct Row {
    std::vector<std::pair<std::string, std::string>> columns;

    std::string get(const std::string& name) const {
        for (auto& [key, value] : columns) {
            if (key == name) return value;
        }
        return "";
    }

    int getInt(const std::string& name) const {
        return std::stoi(get(name));
    }

    std::optional<int> getOptionalInt(const std::string& name) const {
        auto val = get(name);
        if (val.empty()) return std::nullopt;
        return std::stoi(val);
    }

    bool getBool(const std::string& name) const {
        auto val = get(name);
        return val == "t" || val == "true" || val == "1";
    }

    bool isNull(const std::string& name) const {
        // Implementation tracks null fields separately
        return nullFields_.count(name) > 0;
    }

    std::set<std::string> nullFields_;
};
```

### Query Helpers

```cpp
class Database {
public:
    // ... pool methods above ...

    // Execute query, return all matching rows
    std::vector<Row> query(const std::string& sql, const std::vector<std::string>& params) {
        ConnectionGuard conn(*this);
        auto start = std::chrono::steady_clock::now();

        // Convert params to C strings
        std::vector<const char*> paramValues;
        for (auto& p : params) {
            paramValues.push_back(p.empty() ? nullptr : p.c_str());
        }

        PGresult* result = PQexecParams(
            conn.get(),
            sql.c_str(),
            static_cast<int>(params.size()),
            nullptr, // paramTypes (let PostgreSQL infer)
            paramValues.data(),
            nullptr, // paramLengths
            nullptr, // paramFormats
            0        // text result format
        );

        auto elapsed = std::chrono::duration<double, std::milli>(
            std::chrono::steady_clock::now() - start
        ).count();

        // Log slow queries
        if (elapsed > slowQueryThresholdMs_) {
            Logger::warn("Slow query", {{"sql", sql}, {"duration_ms", elapsed}});
        }

        if (PQresultStatus(result) != PGRES_TUPLES_OK) {
            std::string error = PQresultErrorMessage(result);
            PQclear(result);
            throw std::runtime_error("Query failed: " + error);
        }

        std::vector<Row> rows;
        int nRows = PQntuples(result);
        int nCols = PQnfields(result);

        for (int i = 0; i < nRows; ++i) {
            Row row;
            for (int j = 0; j < nCols; ++j) {
                std::string name = PQfname(result, j);
                if (PQgetisnull(result, i, j)) {
                    row.columns.emplace_back(name, "");
                    row.nullFields_.insert(name);
                } else {
                    row.columns.emplace_back(name, PQgetvalue(result, i, j));
                }
            }
            rows.push_back(std::move(row));
        }

        PQclear(result);
        return rows;
    }

    // Execute query, return first row or nullopt
    std::optional<Row> queryOne(const std::string& sql, const std::vector<std::string>& params) {
        auto rows = query(sql, params);
        if (rows.empty()) return std::nullopt;
        return rows[0];
    }

    // Execute query, return single scalar value
    template<typename T>
    std::optional<T> queryScalar(const std::string& sql, const std::vector<std::string>& params);

    template<>
    std::optional<int> queryScalar<int>(const std::string& sql, const std::vector<std::string>& params) {
        auto row = queryOne(sql, params);
        if (!row) return std::nullopt;
        auto val = row->columns[0].second;
        if (val.empty()) return std::nullopt;
        return std::stoi(val);
    }

    template<>
    std::optional<bool> queryScalar<bool>(const std::string& sql, const std::vector<std::string>& params) {
        auto row = queryOne(sql, params);
        if (!row) return std::nullopt;
        auto val = row->columns[0].second;
        return val == "t" || val == "true" || val == "1";
    }

    // Execute non-SELECT statement, return affected row count
    int execute(const std::string& sql, const std::vector<std::string>& params) {
        ConnectionGuard conn(*this);

        std::vector<const char*> paramValues;
        for (auto& p : params) {
            paramValues.push_back(p.empty() ? nullptr : p.c_str());
        }

        PGresult* result = PQexecParams(
            conn.get(), sql.c_str(),
            static_cast<int>(params.size()),
            nullptr, paramValues.data(),
            nullptr, nullptr, 0
        );

        if (PQresultStatus(result) != PGRES_COMMAND_OK) {
            std::string error = PQresultErrorMessage(result);
            PQclear(result);
            throw std::runtime_error("Execute failed: " + error);
        }

        int affected = std::atoi(PQcmdTuples(result));
        PQclear(result);
        return affected;
    }
};
```

## Transaction Helper

```cpp
template<typename T>
T Database::transaction(std::function<T(Database&)> callback) {
    ConnectionGuard conn(*this);

    PGresult* beginResult = PQexec(conn.get(), "BEGIN");
    PQclear(beginResult);

    try {
        T result = callback(*this);

        PGresult* commitResult = PQexec(conn.get(), "COMMIT");
        PQclear(commitResult);

        return result;
    } catch (...) {
        PGresult* rollbackResult = PQexec(conn.get(), "ROLLBACK");
        PQclear(rollbackResult);
        throw;
    }
}

// Void specialization
template<>
void Database::transaction<void>(std::function<void(Database&)> callback) {
    ConnectionGuard conn(*this);
    PGresult* beginResult = PQexec(conn.get(), "BEGIN");
    PQclear(beginResult);
    try {
        callback(*this);
        PGresult* commitResult = PQexec(conn.get(), "COMMIT");
        PQclear(commitResult);
    } catch (...) {
        PGresult* rollbackResult = PQexec(conn.get(), "ROLLBACK");
        PQclear(rollbackResult);
        throw;
    }
}

// Usage
db.transaction<void>([&](Database& tx) {
    tx.execute("UPDATE accounts SET balance = balance - $1 WHERE id = $2", {"100", "1"});
    tx.execute("UPDATE accounts SET balance = balance + $1 WHERE id = $2", {"100", "2"});
});
```

## Migration System

### Schema Migrations Table

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
```

### Migration Runner

```cpp
class Migrations {
public:
    Migrations(Database& db, const std::string& migrationsDir)
        : db_(db), migrationsDir_(migrationsDir) {}

    void runPending() {
        ensureMigrationsTable();

        auto applied = getAppliedVersions();
        auto available = scanMigrationFiles();

        for (auto& [version, filename] : available) {
            if (applied.count(version)) continue;

            Logger::info("Running migration", {{"version", version}, {"file", filename}});

            std::string sql = readFile(migrationsDir_ + "/" + filename);
            db_.executeRaw(sql); // Execute raw SQL (migration files are trusted)

            db_.execute(
                "INSERT INTO schema_migrations (version, filename) VALUES ($1, $2)",
                {std::to_string(version), filename}
            );

            Logger::info("Migration complete", {{"version", version}});
        }
    }

private:
    void ensureMigrationsTable() {
        db_.executeRaw(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "  version INTEGER PRIMARY KEY,"
            "  filename VARCHAR(255) NOT NULL,"
            "  applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()"
            ")"
        );
    }

    std::set<int> getAppliedVersions() {
        auto rows = db_.query("SELECT version FROM schema_migrations ORDER BY version", {});
        std::set<int> versions;
        for (auto& row : rows) versions.insert(row.getInt("version"));
        return versions;
    }

    // Scan directory for files matching NNN_name.sql pattern
    std::map<int, std::string> scanMigrationFiles() {
        std::map<int, std::string> files;
        for (auto& entry : std::filesystem::directory_iterator(migrationsDir_)) {
            auto filename = entry.path().filename().string();
            if (filename.size() < 5 || filename.substr(filename.size() - 4) != ".sql") continue;

            auto underscorePos = filename.find('_');
            if (underscorePos == std::string::npos) continue;

            int version = std::stoi(filename.substr(0, underscorePos));
            files[version] = filename;
        }
        return files;
    }

    Database& db_;
    std::string migrationsDir_;
};
```

## Complete SQL Schema

### 001_initial_schema.sql

```sql
-- =====================================================
-- USERS & AUTH
-- =====================================================

CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    display_name VARCHAR(100),
    bio TEXT DEFAULT '',
    avatar_path VARCHAR(500),
    role VARCHAR(20) NOT NULL DEFAULT 'member',  -- 'admin', 'member'
    theme_pref VARCHAR(20) DEFAULT 'system',     -- 'dark', 'light', 'system'
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    last_active TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_last_active ON users(last_active);

CREATE TABLE invite_codes (
    id SERIAL PRIMARY KEY,
    code VARCHAR(64) UNIQUE NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_invite_codes_code ON invite_codes(code);

CREATE TABLE sessions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash VARCHAR(128) UNIQUE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_token ON sessions(refresh_token_hash);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- =====================================================
-- FILES & FOLDERS
-- =====================================================

CREATE TABLE folders (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    parent_folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_folders_owner ON folders(owner_id);
CREATE INDEX idx_folders_parent ON folders(parent_folder_id);

CREATE TABLE folder_permissions (
    id SERIAL PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission_level INTEGER NOT NULL DEFAULT 1,  -- 1=view, 2=edit, 3=admin
    UNIQUE(folder_id, user_id)
);

CREATE INDEX idx_folder_perms_folder ON folder_permissions(folder_id);
CREATE INDEX idx_folder_perms_user ON folder_permissions(user_id);

CREATE TABLE files (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    filepath VARCHAR(500) NOT NULL,
    mime_type VARCHAR(100) NOT NULL DEFAULT 'application/octet-stream',
    size_bytes BIGINT NOT NULL DEFAULT 0,
    content_hash VARCHAR(128),
    version INTEGER NOT NULL DEFAULT 1,
    parent_version_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_files_owner ON files(owner_id);
CREATE INDEX idx_files_folder ON files(folder_id);
CREATE INDEX idx_files_hash ON files(content_hash);
CREATE INDEX idx_files_parent_version ON files(parent_version_id);
CREATE INDEX idx_files_filename ON files(owner_id, filename);

CREATE TABLE share_links (
    id SERIAL PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    token VARCHAR(128) UNIQUE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_share_links_token ON share_links(token);

-- Chunked upload tracking (temporary, cleaned up after completion)
CREATE TABLE chunked_uploads (
    id SERIAL PRIMARY KEY,
    upload_id VARCHAR(64) UNIQUE NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    file_size BIGINT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    chunk_size BIGINT NOT NULL,
    total_chunks INTEGER NOT NULL,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_chunked_uploads_upload_id ON chunked_uploads(upload_id);

-- =====================================================
-- MEDIA
-- =====================================================

CREATE TABLE media_metadata (
    id SERIAL PRIMARY KEY,
    file_id INTEGER UNIQUE NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    title VARCHAR(500),
    artist VARCHAR(500),
    album VARCHAR(500),
    track_number INTEGER,
    year INTEGER,
    genre VARCHAR(100),
    duration_seconds DOUBLE PRECISION,
    cover_art_path VARCHAR(500),
    codec VARCHAR(50),
    bitrate INTEGER,
    extracted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_media_file ON media_metadata(file_id);
CREATE INDEX idx_media_artist ON media_metadata(artist);
CREATE INDEX idx_media_album ON media_metadata(album);

CREATE TABLE playlists (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    is_shared BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_playlists_owner ON playlists(owner_id);

CREATE TABLE playlist_tracks (
    id SERIAL PRIMARY KEY,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    UNIQUE(playlist_id, file_id)
);

CREATE INDEX idx_playlist_tracks_playlist ON playlist_tracks(playlist_id);
CREATE INDEX idx_playlist_tracks_position ON playlist_tracks(playlist_id, position);

-- =====================================================
-- PROJECTS
-- =====================================================

CREATE TABLE projects (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    description_md TEXT DEFAULT '',
    cover_image_path VARCHAR(500),
    github_url VARCHAR(500),
    demo_url VARCHAR(500),
    is_featured BOOLEAN DEFAULT FALSE,
    is_public BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_projects_owner ON projects(owner_id);
CREATE INDEX idx_projects_featured ON projects(is_featured);
CREATE INDEX idx_projects_public ON projects(is_public, created_at DESC);

CREATE TABLE project_tags (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    tag VARCHAR(50) NOT NULL,
    PRIMARY KEY (project_id, tag)
);

CREATE INDEX idx_project_tags_tag ON project_tags(tag);

CREATE TABLE project_files (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    file_type VARCHAR(20) NOT NULL DEFAULT 'other',  -- screenshot, video, binary, other
    display_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_project_files_project ON project_files(project_id);

-- =====================================================
-- DASHBOARD
-- =====================================================

CREATE TABLE widget_configs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    widget_type VARCHAR(50) NOT NULL,   -- weather, rss, stats, activity, calendar
    position_x INTEGER NOT NULL DEFAULT 0,
    position_y INTEGER NOT NULL DEFAULT 0,
    width INTEGER NOT NULL DEFAULT 1,
    height INTEGER NOT NULL DEFAULT 1,
    config_json JSONB DEFAULT '{}',     -- Widget-specific settings
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_widget_configs_user ON widget_configs(user_id);

CREATE TABLE rss_feeds (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url VARCHAR(500) NOT NULL,
    title VARCHAR(255),
    last_fetched TIMESTAMP WITH TIME ZONE,
    cached_content JSONB DEFAULT '[]',
    UNIQUE(user_id, url)
);

CREATE INDEX idx_rss_feeds_user ON rss_feeds(user_id);

-- calendar_events (001) was retired by migration 019: its rows were moved into
-- `events` (012, owner-only, local time + IANA timezone, RRULE) and the table
-- dropped. See server/src/db/migrations/012_events.sql and 013_event_reminders.sql.

-- =====================================================
-- CHAT
-- =====================================================

CREATE TABLE chat_channels (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100),
    type VARCHAR(20) NOT NULL DEFAULT 'group',  -- direct, group, general
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_channels_type ON chat_channels(type);

CREATE TABLE channel_members (
    channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (channel_id, user_id)
);

CREATE INDEX idx_channel_members_user ON channel_members(user_id);

CREATE TABLE messages (
    id SERIAL PRIMARY KEY,
    channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL DEFAULT '',
    attachment_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
    edited_at TIMESTAMP WITH TIME ZONE,
    deleted_at TIMESTAMP WITH TIME ZONE,     -- Soft delete
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_messages_channel ON messages(channel_id, id DESC);
CREATE INDEX idx_messages_sender ON messages(sender_id);
CREATE INDEX idx_messages_channel_created ON messages(channel_id, created_at DESC);

CREATE TABLE message_reads (
    channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    read_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (channel_id, user_id)
);

-- =====================================================
-- ACTIVITY & NOTIFICATIONS
-- =====================================================

CREATE TABLE activity_log (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action_type VARCHAR(50) NOT NULL,
    target_type VARCHAR(50) NOT NULL,
    target_id INTEGER,
    metadata_json JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_activity_user ON activity_log(user_id, created_at DESC);
CREATE INDEX idx_activity_created ON activity_log(created_at DESC);
CREATE INDEX idx_activity_target ON activity_log(target_type, target_id);

CREATE TABLE notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT DEFAULT '',
    target_url VARCHAR(500),
    is_read BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_notifications_user ON notifications(user_id, is_read, created_at DESC);
CREATE INDEX idx_notifications_unread ON notifications(user_id, is_read) WHERE is_read = FALSE;

CREATE TABLE notification_preferences (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type VARCHAR(50) NOT NULL,
    enabled BOOLEAN DEFAULT TRUE,
    PRIMARY KEY (user_id, event_type)
);
```

## Performance Notes

### Cursor-Based Pagination (Preferred over OFFSET)

```sql
-- BAD: OFFSET-based (slow on large tables, inconsistent with inserts)
SELECT * FROM messages WHERE channel_id = 1 ORDER BY id DESC LIMIT 50 OFFSET 200;

-- GOOD: Cursor-based (consistent, uses index)
SELECT * FROM messages WHERE channel_id = 1 AND id < 5000 ORDER BY id DESC LIMIT 50;
```

### EXPLAIN ANALYZE

Use to verify query plans:
```sql
EXPLAIN ANALYZE SELECT m.*, u.username
FROM messages m JOIN users u ON m.sender_id = u.id
WHERE m.channel_id = 1 AND m.deleted_at IS NULL
ORDER BY m.id DESC LIMIT 50;
```

Look for:
- **Seq Scan** on large tables → add index
- **Nested Loop** with large inner set → consider hash join
- **Sort** on unindexed column → add index or use existing index order
- **Rows** estimate far from actual → run `ANALYZE tablename`

### JSONB Indexing

For querying within `metadata_json` or `config_json`:

```sql
-- GIN index for containment queries
CREATE INDEX idx_activity_metadata ON activity_log USING GIN (metadata_json);

-- Query: find activities where metadata contains a specific filename
SELECT * FROM activity_log WHERE metadata_json @> '{"filename": "report.pdf"}';

-- Expression index for specific keys
CREATE INDEX idx_widget_type ON widget_configs ((config_json->>'location'));
```

### Useful Monitoring

```sql
-- pg_stat_statements: find slow queries
SELECT query, calls, mean_exec_time, total_exec_time
FROM pg_stat_statements
ORDER BY mean_exec_time DESC LIMIT 20;

-- Active connections
SELECT count(*) FROM pg_stat_activity WHERE state = 'active';

-- Table sizes
SELECT relname, pg_size_pretty(pg_total_relation_size(relid))
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC;

-- Index usage
SELECT indexrelname, idx_scan, idx_tup_read
FROM pg_stat_user_indexes ORDER BY idx_scan DESC;

-- Unused indexes (candidates for removal)
SELECT indexrelname, idx_scan FROM pg_stat_user_indexes
WHERE idx_scan = 0 AND indexrelname NOT LIKE '%_pkey';
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| SQL injection vulnerability | String concatenation in query | Always use `PQexecParams` with parameterized queries |
| Connection exhaustion | Not returning connections to pool | Use RAII `ConnectionGuard` for automatic return |
| Deadlock under load | Transactions acquiring locks in different order | Always lock tables/rows in consistent order |
| Slow queries after data grows | Missing indexes | Add indexes on columns used in WHERE, JOIN, ORDER BY |
| OFFSET pagination gets slower as page increases | OFFSET scans and discards rows | Use cursor-based pagination (WHERE id < last_seen_id) |
| Stale connection causes query failure | PostgreSQL server restarted, pool has dead connections | Check `PQstatus` on acquire, `PQreset` if needed |
| Integer overflow on file sizes | Using INT for size_bytes | Use BIGINT for any column that could exceed 2GB |
| Migration runs out of order | Non-sequential numbering | Always use sequential numbered prefixes (001, 002, ...) |
| NULL comparison fails | Using `= NULL` instead of `IS NULL` | Always use `IS NULL` / `IS NOT NULL` in SQL |
| Unique constraint violation on upsert | Not using ON CONFLICT | Use `INSERT ... ON CONFLICT DO UPDATE` for upserts |
