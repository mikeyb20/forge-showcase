#pragma once

#include <string>
#include <unordered_map>
#include <vector>

namespace forge {

enum class ServerMode { Development, Production };

class Config {
public:
    static Config load(const std::string& path);

    std::string get(const std::string& key, const std::string& defaultValue = "") const;
    int getInt(const std::string& key, int defaultValue = 0) const;
    int64_t getInt64(const std::string& key, int64_t defaultValue = 0) const;
    bool getBool(const std::string& key, bool defaultValue = false) const;
    bool has(const std::string& key) const;

    // Parses the "mode" key. Throws std::runtime_error on an unrecognized value
    // (only development/production are valid). Empty -> defaultValue.
    ServerMode getMode(const std::string& key = "mode",
                       ServerMode defaultValue = ServerMode::Development) const;

    void set(const std::string& key, const std::string& value);

private:
    std::unordered_map<std::string, std::string> values_;
};

// Browser origins allowed for credentialed CORS and the WebSocket Origin check
// (public-Forge N7). Reads `allowed_origins` (comma-separated) plus the older
// single `allowed_origin`, in that order, trimmed, without a trailing slash and
// without duplicates. Neither set -> {"http://localhost:3000"} (development).
std::vector<std::string> allowedOrigins(const Config& config);

// Validates security-critical startup config. Throws std::runtime_error on a
// fatal misconfiguration; the caller should log the message and exit non-zero.
// Enforces: jwt_secret present; valid mode; and in production a concrete,
// scheme-qualified, non-wildcard origin in allowed_origins / allowed_origin.
void validateStartupConfig(const Config& config);

} // namespace forge
