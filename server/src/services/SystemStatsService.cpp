#include "SystemStatsService.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <cctype>
#include <chrono>
#include <ctime>
#include <fstream>
#include <sstream>
#include <string>
#include <utility>

#include <sys/statvfs.h>

namespace forge {

SystemStatsService::SystemStatsService(const std::string& storagePath, std::string backupStatusPath)
    : storagePath_(storagePath)
    , backupStatusPath_(std::move(backupStatusPath))
    , startTime_(std::chrono::steady_clock::now()) {}

namespace {

constexpr std::streamsize kMaxBackupStatusBytes = 64;

// "YYYY-MM-DDTHH:MM:SS" then an optional fraction and zone ("Z", "+01:00").
bool looksLikeIsoTimestamp(const std::string& s) {
    static const char* pattern = "dddd-dd-ddTdd:dd:dd";
    const size_t n = std::char_traits<char>::length(pattern);
    if (s.size() < n) return false;
    for (size_t i = 0; i < n; ++i) {
        const unsigned char c = static_cast<unsigned char>(s[i]);
        if (pattern[i] == 'd' ? !std::isdigit(c) : c != static_cast<unsigned char>(pattern[i])) {
            return false;
        }
    }
    for (size_t i = n; i < s.size(); ++i) {
        const unsigned char c = static_cast<unsigned char>(s[i]);
        if (!std::isdigit(c) && c != '+' && c != '-' && c != ':' && c != '.' && c != 'Z') {
            return false;
        }
    }
    return true;
}

} // namespace

std::optional<std::string> SystemStatsService::readBackupTimestamp(const std::string& path) {
    if (path.empty()) return std::nullopt;
    std::ifstream file(path, std::ios::binary);
    if (!file) return std::nullopt;
    char buf[kMaxBackupStatusBytes + 1];
    file.read(buf, sizeof(buf));
    const std::streamsize got = file.gcount();
    if (got <= 0 || got > kMaxBackupStatusBytes) return std::nullopt;
    std::string value = StringUtil::trim(std::string(buf, static_cast<size_t>(got)));
    if (!looksLikeIsoTimestamp(value)) return std::nullopt;
    return value;
}

std::optional<std::string> SystemStatsService::lastBackupAt() const {
    return readBackupTimestamp(backupStatusPath_);
}

SystemStatsService::CpuTimes SystemStatsService::readCpuTimes() {
    CpuTimes times;
    std::ifstream file("/proc/stat");
    if (!file) return times;

    std::string line;
    if (!std::getline(file, line)) return times;

    // First line: "cpu  user nice system idle iowait irq softirq steal ..."
    if (line.substr(0, 4) != "cpu ") return times;

    std::istringstream iss(line.substr(4));
    iss >> times.user >> times.nice >> times.system >> times.idle
        >> times.iowait >> times.irq >> times.softirq >> times.steal;
    return times;
}

double SystemStatsService::calculateCpuPercent(const CpuTimes& current) {
    if (!hasPrevCpu_) {
        hasPrevCpu_ = true;
        prevCpu_ = current;
        return 0.0;
    }

    uint64_t deltaActive = current.totalActive() - prevCpu_.totalActive();
    uint64_t deltaTotal = current.total() - prevCpu_.total();
    prevCpu_ = current;

    if (deltaTotal == 0) return 0.0;
    return static_cast<double>(deltaActive) / static_cast<double>(deltaTotal) * 100.0;
}

SystemStatsService::MemInfo SystemStatsService::readMemoryInfo() {
    MemInfo info;
    std::ifstream file("/proc/meminfo");
    if (!file) return info;

    std::string line;
    bool gotTotal = false, gotAvailable = false;

    while (std::getline(file, line) && !(gotTotal && gotAvailable)) {
        if (line.compare(0, 9, "MemTotal:") == 0) {
            std::istringstream iss(line.substr(9));
            uint64_t kb = 0;
            iss >> kb;
            info.totalBytes = kb * 1024;
            gotTotal = true;
        } else if (line.compare(0, 13, "MemAvailable:") == 0) {
            std::istringstream iss(line.substr(13));
            uint64_t kb = 0;
            iss >> kb;
            info.availableBytes = kb * 1024;
            gotAvailable = true;
        }
    }
    return info;
}

SystemStatsService::DiskInfo SystemStatsService::readDiskInfo() {
    DiskInfo info;
    struct statvfs stat;
    if (statvfs(storagePath_.c_str(), &stat) != 0) return info;

    info.totalBytes = static_cast<uint64_t>(stat.f_blocks) * stat.f_frsize;
    uint64_t freeBytes = static_cast<uint64_t>(stat.f_bavail) * stat.f_frsize;
    info.usedBytes = info.totalBytes - freeBytes;
    return info;
}

StatsSnapshot SystemStatsService::collect() {
    StatsSnapshot snap;

    // CPU
    auto cpuTimes = readCpuTimes();
    snap.cpuPercent = calculateCpuPercent(cpuTimes);

    // Memory
    auto mem = readMemoryInfo();
    snap.memoryTotalBytes = mem.totalBytes;
    snap.memoryUsedBytes = mem.totalBytes - mem.availableBytes;
    snap.memoryPercent = mem.totalBytes > 0
        ? static_cast<double>(snap.memoryUsedBytes) / static_cast<double>(mem.totalBytes) * 100.0
        : 0.0;

    // Disk
    auto disk = readDiskInfo();
    snap.diskTotalBytes = disk.totalBytes;
    snap.diskUsedBytes = disk.usedBytes;
    snap.diskPercent = disk.totalBytes > 0
        ? static_cast<double>(disk.usedBytes) / static_cast<double>(disk.totalBytes) * 100.0
        : 0.0;

    // Connection counts
    snap.activeConnections = connectionCounter_ ? connectionCounter_() : 0;
    snap.wsConnections = wsConnectionCounter_ ? wsConnectionCounter_() : 0;

    // Uptime
    auto now = std::chrono::steady_clock::now();
    snap.uptimeSeconds = std::chrono::duration_cast<std::chrono::seconds>(
        now - startTime_).count();

    // Timestamp (ISO 8601)
    auto sysNow = std::chrono::system_clock::now();
    auto timeT = std::chrono::system_clock::to_time_t(sysNow);
    char buf[64];
    struct tm tm;
    gmtime_r(&timeT, &tm);
    strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
    snap.timestamp = buf;

    // Push to ring buffer
    history_.push_back(snap);
    if (history_.size() > MAX_HISTORY) {
        history_.pop_front();
    }

    return snap;
}

StatsSnapshot SystemStatsService::current() const {
    if (history_.empty()) return StatsSnapshot{};
    return history_.back();
}

const std::deque<StatsSnapshot>& SystemStatsService::history() const {
    return history_;
}

JsonValue SystemStatsService::toJson(const StatsSnapshot& snap) {
    JsonValue j;
    j["cpu_percent"] = snap.cpuPercent;
    j["memory_percent"] = snap.memoryPercent;
    j["memory_used_bytes"] = snap.memoryUsedBytes;
    j["memory_total_bytes"] = snap.memoryTotalBytes;
    j["disk_percent"] = snap.diskPercent;
    j["disk_used_bytes"] = snap.diskUsedBytes;
    j["disk_total_bytes"] = snap.diskTotalBytes;
    j["active_connections"] = snap.activeConnections;
    j["ws_connections"] = snap.wsConnections;
    j["uptime_seconds"] = snap.uptimeSeconds;
    j["timestamp"] = snap.timestamp;
    return j;
}

void SystemStatsService::setConnectionCounter(std::function<int()> fn) {
    connectionCounter_ = std::move(fn);
}

void SystemStatsService::setWSConnectionCounter(std::function<int()> fn) {
    wsConnectionCounter_ = std::move(fn);
}

} // namespace forge
