#pragma once

#include <fstream>
#include <chrono>
#include <mutex>
#include <string>
#include <unordered_set>
#include <nlohmann/json.hpp>

namespace forge {

class Logger {
public:
    enum class Level { DEBUG, INFO, WARN, ERROR };

    static void setLevel(Level level);
    static Level levelFromString(const std::string& str);

    // Category filtering
    static void setEnabledCategories(const std::string& commaList);

    // File output
    static void setOutputFile(const std::string& path);
    static void closeOutputFile();

    // Write out buffered INFO/DEBUG lines now (the event loop calls this each pass;
    // WARN and ERROR are never held back).
    static void flush();
    // Off (each line written at once) unless main() turns it on (log_buffered, default on).
    static void setBuffered(bool on);

    // Legacy API (category defaults to "general")
    static void debug(const std::string& message,
                      const nlohmann::json& context = nlohmann::json::object());
    static void info(const std::string& message,
                     const nlohmann::json& context = nlohmann::json::object());
    static void warn(const std::string& message,
                     const nlohmann::json& context = nlohmann::json::object());
    static void error(const std::string& message,
                      const nlohmann::json& context = nlohmann::json::object());

    // Category-aware API
    static void debug(const std::string& category, const std::string& message,
                      const nlohmann::json& context = nlohmann::json::object());
    static void info(const std::string& category, const std::string& message,
                     const nlohmann::json& context = nlohmann::json::object());
    static void warn(const std::string& category, const std::string& message,
                     const nlohmann::json& context = nlohmann::json::object());
    static void error(const std::string& category, const std::string& message,
                      const nlohmann::json& context = nlohmann::json::object());

private:
    static std::mutex mutex_;
    static Level minLevel_;
    static std::unordered_set<std::string> enabledCategories_;
    static bool allCategoriesEnabled_;
    static std::ofstream logFile_;
    static std::string& buffer_;
    static bool buffered_;
    static std::chrono::steady_clock::time_point lastFlush_;
    static constexpr size_t kFlushBytes = 16 * 1024;
    static constexpr std::chrono::milliseconds kFlushInterval{1000};

    static void flushLocked(std::chrono::steady_clock::time_point now);

    static void emit(Level level, const std::string& category,
                     const std::string& message, const nlohmann::json& context);
    static std::string currentTimestamp();
    static const char* levelToString(Level level);
};

} // namespace forge
