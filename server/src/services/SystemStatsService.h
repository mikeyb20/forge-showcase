#pragma once

#include "../util/Json.h"

#include <chrono>
#include <deque>
#include <functional>
#include <optional>
#include <string>

namespace forge {

struct StatsSnapshot {
    double cpuPercent = 0.0;
    double memoryPercent = 0.0;
    uint64_t memoryUsedBytes = 0;
    uint64_t memoryTotalBytes = 0;
    double diskPercent = 0.0;
    uint64_t diskUsedBytes = 0;
    uint64_t diskTotalBytes = 0;
    int activeConnections = 0;
    int wsConnections = 0;
    int64_t uptimeSeconds = 0;
    std::string timestamp;
};

class SystemStatsService {
public:
    static constexpr const char* kDefaultBackupStatusPath = "/var/backups/forge/last-success";

    // backupStatusPath: the file scripts/backup.sh rewrites with `date -Is`
    // after each fully successful backup.
    explicit SystemStatsService(const std::string& storagePath,
                                std::string backupStatusPath = kDefaultBackupStatusPath);
    ~SystemStatsService() = default;

    // Collect fresh readings, push to ring buffer, return snapshot
    StatsSnapshot collect();

    // Return last snapshot without re-collecting
    StatsSnapshot current() const;

    // Return full ring buffer history
    const std::deque<StatsSnapshot>& history() const;

    // Serialize a snapshot to JSON
    static JsonValue toJson(const StatsSnapshot& snap);

    // Last successful backup time as written by scripts/backup.sh, read fresh
    // on each call (at most 64 bytes). Not part of StatsSnapshot, so it never
    // enters the history ring.
    std::optional<std::string> lastBackupAt() const;

    // Trimmed content of `path` if it is a short ISO-8601 timestamp
    // ("2026-12-05T03:00:01-05:00"); nullopt if missing, unreadable, empty,
    // longer than 64 bytes or not a timestamp.
    static std::optional<std::string> readBackupTimestamp(const std::string& path);

    // Callbacks for connection counts (set from Server)
    void setConnectionCounter(std::function<int()> fn);
    void setWSConnectionCounter(std::function<int()> fn);

private:
    struct CpuTimes {
        uint64_t user = 0;
        uint64_t nice = 0;
        uint64_t system = 0;
        uint64_t idle = 0;
        uint64_t iowait = 0;
        uint64_t irq = 0;
        uint64_t softirq = 0;
        uint64_t steal = 0;

        uint64_t totalActive() const {
            return user + nice + system + iowait + irq + softirq + steal;
        }
        uint64_t total() const { return totalActive() + idle; }
    };

    CpuTimes readCpuTimes();
    double calculateCpuPercent(const CpuTimes& current);

    struct MemInfo {
        uint64_t totalBytes = 0;
        uint64_t availableBytes = 0;
    };
    MemInfo readMemoryInfo();

    struct DiskInfo {
        uint64_t totalBytes = 0;
        uint64_t usedBytes = 0;
    };
    DiskInfo readDiskInfo();

    std::string storagePath_;
    std::string backupStatusPath_;
    std::chrono::steady_clock::time_point startTime_;
    CpuTimes prevCpu_;
    bool hasPrevCpu_ = false;

    std::deque<StatsSnapshot> history_;
    static constexpr size_t MAX_HISTORY = 720;

    std::function<int()> connectionCounter_;
    std::function<int()> wsConnectionCounter_;
};

} // namespace forge
