#include "Config.h"
#include "Logger.h"
#include "StringUtil.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <fstream>
#include <stdexcept>

namespace forge {

// Expand ${VAR} references against the process environment. An undefined VAR
// expands to the empty string. Lets server.conf pull secrets from the env
// (e.g. jwt_secret=${FORGE_JWT_SECRET}) instead of committing them to disk.
static std::string expandEnvVars(const std::string& in) {
    std::string out;
    for (size_t i = 0; i < in.size();) {
        if (in[i] == '$' && i + 1 < in.size() && in[i + 1] == '{') {
            size_t end = in.find('}', i + 2);
            if (end != std::string::npos) {
                const char* v = std::getenv(in.substr(i + 2, end - i - 2).c_str());
                out += v ? v : "";
                i = end + 1;
                continue;
            }
        }
        out += in[i++];
    }
    return out;
}

Config Config::load(const std::string& path) {
    Config config;

    std::ifstream file(path);
    if (!file.is_open()) {
        Logger::warn("config", "Failed to open config file: " + path, {});
        return config;
    }

    std::string line;
    while (std::getline(file, line)) {
        // Strip comments
        auto commentPos = line.find('#');
        if (commentPos != std::string::npos) {
            line = line.substr(0, commentPos);
        }

        line = StringUtil::trim(line);
        if (line.empty()) continue;

        // Split on first '='
        auto eqPos = line.find('=');
        if (eqPos == std::string::npos) {
            Logger::debug("config", "Skipping malformed config line", {{"line", line}});
            continue;
        }

        std::string key = StringUtil::trim(line.substr(0, eqPos));
        std::string value = StringUtil::trim(line.substr(eqPos + 1));

        if (!key.empty()) {
            config.values_[key] = expandEnvVars(value);
        }
    }

    return config;
}

std::string Config::get(const std::string& key, const std::string& defaultValue) const {
    auto it = values_.find(key);
    if (it != values_.end()) {
        return it->second;
    }
    return defaultValue;
}

int Config::getInt(const std::string& key, int defaultValue) const {
    auto str = get(key);
    if (str.empty()) return defaultValue;
    return StringUtil::toInt(str).value_or(defaultValue);
}

int64_t Config::getInt64(const std::string& key, int64_t defaultValue) const {
    auto str = get(key);
    if (str.empty()) return defaultValue;
    return StringUtil::toInt64(str).value_or(defaultValue);
}

bool Config::getBool(const std::string& key, bool defaultValue) const {
    auto str = get(key);
    if (str.empty()) return defaultValue;

    std::string lower = StringUtil::toLower(str);

    if (lower == "true" || lower == "1" || lower == "yes") return true;
    if (lower == "false" || lower == "0" || lower == "no") return false;
    return defaultValue;
}

bool Config::has(const std::string& key) const {
    return values_.find(key) != values_.end();
}

void Config::set(const std::string& key, const std::string& value) {
    values_[key] = value;
}

ServerMode Config::getMode(const std::string& key, ServerMode defaultValue) const {
    std::string v = get(key);
    if (v.empty()) return defaultValue;
    std::string lower = StringUtil::toLower(v);
    if (lower == "production" || lower == "prod") return ServerMode::Production;
    if (lower == "development" || lower == "dev") return ServerMode::Development;
    throw std::runtime_error("Invalid 'mode' value '" + v +
                             "' (expected 'development' or 'production')");
}

void validateStartupConfig(const Config& config) {
    // jwt_secret is mandatory: an empty secret would otherwise leave auth
    // silently disabled (degraded mode) rather than failing loudly.
    if (config.get("jwt_secret").empty()) {
        throw std::runtime_error(
            "jwt_secret must be configured — auth cannot run without it");
    }

    ServerMode mode = config.getMode();  // throws on an unrecognized mode value

    if (mode == ServerMode::Production) {
        // Audit A-6: a guessable secret lets anyone mint admin tokens.
        const std::string secret = config.get("jwt_secret");
        const std::string lower = StringUtil::toLower(secret);
        if (secret.size() < 32) {
            throw std::runtime_error("jwt_secret must be at least 32 characters in production "
                                     "(make one with: openssl rand -hex 32)");
        }
        for (const char* weak : {"change-in-production", "change_me", "changeme", "dev-testing-secret",
                                 "<openssl", "example", "placeholder"}) {
            if (lower.find(weak) != std::string::npos) {
                throw std::runtime_error("jwt_secret is a sample value; set a random one in production "
                                         "(openssl rand -hex 32)");
            }
        }
    }

    // S-06: the two-step secrets' own key. A typo must not quietly fall back to the
    // jwt_secret key, so a malformed one stops startup; a missing one only warns.
    const std::string totpKey = StringUtil::trim(config.get("totp_key"));
    if (!totpKey.empty()) {
        bool hex = totpKey.size() == 64;
        for (char c : totpKey) hex = hex && std::isxdigit(static_cast<unsigned char>(c));
        if (!hex) {
            throw std::runtime_error("totp_key must be exactly 64 hex characters "
                                     "(make one with: openssl rand -hex 32)");
        }
    } else if (mode == ServerMode::Production) {
        Logger::warn("config",
            "totp_key is not set: two-step secrets stay encrypted with a key derived from "
            "jwt_secret, so rotating jwt_secret breaks every two-step login. Add FORGE_TOTP_KEY "
            "to forge.env and totp_key=${FORGE_TOTP_KEY} to server.conf (docs/server_config.md)", {});
    }

    const bool anySet = !StringUtil::trim(config.get("allowed_origins")).empty() ||
                        !StringUtil::trim(config.get("allowed_origin")).empty();
    if (mode == ServerMode::Production) {
        if (!anySet) {
            throw std::runtime_error(
                "allowed_origins (or allowed_origin) must be set when mode=production");
        }
        for (const auto& origin : allowedOrigins(config)) {
            if (origin == "*") {
                throw std::runtime_error(
                    "allowed_origins must not contain '*' with credentialed CORS (mode=production)");
            }
            if (origin.rfind("http://", 0) != 0 && origin.rfind("https://", 0) != 0) {
                throw std::runtime_error(
                    "allowed_origins entries must start with http:// or https:// (got '" + origin + "')");
            }
        }
    } else {
        // Development: tolerate an unset origin (allowedOrigins falls back to
        // http://localhost:3000), but warn on clearly unsafe values.
        if (!anySet) {
            Logger::warn("config",
                "allowed_origins not set; defaulting to http://localhost:3000 (development)", {});
        }
        for (const auto& origin : allowedOrigins(config)) {
            if (origin == "*") {
                Logger::warn("config",
                    "allowed_origins contains '*', unsafe with credentialed CORS; set explicit origins", {});
            }
        }
    }
}

std::vector<std::string> allowedOrigins(const Config& config) {
    std::vector<std::string> out;
    auto addList = [&out](const std::string& raw) {
        size_t start = 0;
        while (start <= raw.size()) {
            size_t comma = raw.find(',', start);
            std::string part = StringUtil::trim(
                raw.substr(start, comma == std::string::npos ? std::string::npos : comma - start));
            while (part.size() > 1 && part.back() == '/') part.pop_back();
            if (!part.empty() && std::find(out.begin(), out.end(), part) == out.end()) {
                out.push_back(part);
            }
            if (comma == std::string::npos) break;
            start = comma + 1;
        }
    };
    addList(config.get("allowed_origins"));
    addList(config.get("allowed_origin"));
    if (out.empty()) out.push_back("http://localhost:3000");
    return out;
}

} // namespace forge
