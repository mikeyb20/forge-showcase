#include "Logger.h"
#include "StringUtil.h"

#include <chrono>
#include <iomanip>
#include <iostream>
#include <sstream>

namespace forge {

std::mutex Logger::mutex_;
Logger::Level Logger::minLevel_ = Level::DEBUG;
std::unordered_set<std::string> Logger::enabledCategories_;
bool Logger::allCategoriesEnabled_ = true;
std::ofstream Logger::logFile_;
// Never freed: threads may still log while static objects are torn down at exit.
std::string& Logger::buffer_ = *new std::string();
bool Logger::buffered_ = false;
std::chrono::steady_clock::time_point Logger::lastFlush_{};

void Logger::setLevel(Level level) {
    minLevel_ = level;
}

Logger::Level Logger::levelFromString(const std::string& str) {
    std::string lower = StringUtil::toLower(str);

    if (lower == "debug") return Level::DEBUG;
    if (lower == "info")  return Level::INFO;
    if (lower == "warn")  return Level::WARN;
    if (lower == "error") return Level::ERROR;
    return Level::INFO;
}

// ─── Category filtering ────────────────────────────────────

void Logger::setEnabledCategories(const std::string& commaList) {
    std::lock_guard<std::mutex> lock(mutex_);
    std::string trimmed = StringUtil::trim(commaList);
    std::string lower = StringUtil::toLower(trimmed);

    if (lower == "all" || lower.empty()) {
        allCategoriesEnabled_ = true;
        enabledCategories_.clear();
        return;
    }

    allCategoriesEnabled_ = false;
    enabledCategories_.clear();

    // Parse CSV
    std::istringstream stream(lower);
    std::string token;
    while (std::getline(stream, token, ',')) {
        std::string cat = StringUtil::trim(token);
        if (!cat.empty()) {
            enabledCategories_.insert(cat);
        }
    }
}

// ─── File output ────────────────────────────────────────────

void Logger::setOutputFile(const std::string& path) {
    std::lock_guard<std::mutex> lock(mutex_);
    flushLocked(std::chrono::steady_clock::now());
    if (logFile_.is_open()) {
        logFile_.close();
    }
    logFile_.open(path, std::ios::app);
}

void Logger::closeOutputFile() {
    std::lock_guard<std::mutex> lock(mutex_);
    flushLocked(std::chrono::steady_clock::now());
    if (logFile_.is_open()) {
        logFile_.close();
    }
}

// ─── Core emit ──────────────────────────────────────────────

void Logger::emit(Level level, const std::string& category,
                  const std::string& message, const nlohmann::json& context) {
    if (level < minLevel_) return;

    // Check category filter (no lock needed for reads of allCategoriesEnabled_
    // since it's only written during config, but we hold the lock below anyway)
    {
        std::lock_guard<std::mutex> lock(mutex_);

        if (!allCategoriesEnabled_ && enabledCategories_.find(category) == enabledCategories_.end()) {
            return;
        }

        nlohmann::json entry;
        entry["timestamp"] = currentTimestamp();
        entry["level"] = levelToString(level);
        entry["category"] = category;
        entry["message"] = message;

        if (!context.empty()) {
            entry["context"] = context;
        }

        // replace: a bad UTF-8 byte in a message or context (a cut multi-byte character,
        // a binary header) becomes U+FFFD instead of throwing out of the logger.
        std::string line = entry.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace) + "\n";
        buffer_ += line;

        // Lines are written in batches: at once for WARN and ERROR, otherwise when the
        // batch is big or a second old. The event loop calls flush() every pass, so an
        // INFO line waits at most about a second. One write per batch instead of a
        // write + flush to two outputs for every request line.
        auto now = std::chrono::steady_clock::now();
        if (!buffered_ || level >= Level::WARN || buffer_.size() >= kFlushBytes ||
            now - lastFlush_ >= kFlushInterval) {
            flushLocked(now);
        }
    }
}

void Logger::setBuffered(bool on) {
    std::lock_guard<std::mutex> lock(mutex_);
    buffered_ = on;
    if (!on) flushLocked(std::chrono::steady_clock::now());
}

void Logger::flush() {
    std::lock_guard<std::mutex> lock(mutex_);
    flushLocked(std::chrono::steady_clock::now());
}

void Logger::flushLocked(std::chrono::steady_clock::time_point now) {
    lastFlush_ = now;
    if (buffer_.empty()) return;
    std::cerr.write(buffer_.data(), static_cast<std::streamsize>(buffer_.size()));
    std::cerr.flush();
    if (logFile_.is_open()) {
        logFile_.write(buffer_.data(), static_cast<std::streamsize>(buffer_.size()));
        logFile_.flush();
    }
    buffer_.clear();
}

// ─── Legacy API (delegates to emit with "general" category) ─

void Logger::debug(const std::string& message, const nlohmann::json& context) {
    emit(Level::DEBUG, "general", message, context);
}

void Logger::info(const std::string& message, const nlohmann::json& context) {
    emit(Level::INFO, "general", message, context);
}

void Logger::warn(const std::string& message, const nlohmann::json& context) {
    emit(Level::WARN, "general", message, context);
}

void Logger::error(const std::string& message, const nlohmann::json& context) {
    emit(Level::ERROR, "general", message, context);
}

// ─── Category-aware API ─────────────────────────────────────

void Logger::debug(const std::string& category, const std::string& message,
                   const nlohmann::json& context) {
    emit(Level::DEBUG, category, message, context);
}

void Logger::info(const std::string& category, const std::string& message,
                  const nlohmann::json& context) {
    emit(Level::INFO, category, message, context);
}

void Logger::warn(const std::string& category, const std::string& message,
                  const nlohmann::json& context) {
    emit(Level::WARN, category, message, context);
}

void Logger::error(const std::string& category, const std::string& message,
                   const nlohmann::json& context) {
    emit(Level::ERROR, category, message, context);
}

// ─── Helpers ────────────────────────────────────────────────

std::string Logger::currentTimestamp() {
    auto now = std::chrono::system_clock::now();
    auto time = std::chrono::system_clock::to_time_t(now);
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        now.time_since_epoch()) % 1000;

    struct tm tmBuf;
    gmtime_r(&time, &tmBuf);
    std::ostringstream oss;
    oss << std::put_time(&tmBuf, "%Y-%m-%dT%H:%M:%S");
    oss << "." << std::setfill('0') << std::setw(3) << ms.count() << "Z";
    return oss.str();
}

const char* Logger::levelToString(Level level) {
    switch (level) {
        case Level::DEBUG: return "DEBUG";
        case Level::INFO:  return "INFO";
        case Level::WARN:  return "WARN";
        case Level::ERROR: return "ERROR";
    }
    return "UNKNOWN";
}

} // namespace forge
