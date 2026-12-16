#include "ExpoPushProvider.h"
#include "../util/Logger.h"

#include <algorithm>
#include <chrono>
#include <thread>

namespace forge {

namespace {

std::string truncate(const std::string& s, size_t n) {
    return s.size() <= n ? s : s.substr(0, n);
}

} // namespace

ExpoPushProvider::ExpoPushProvider(Database& db, std::string accessToken)
    : db_(db), accessToken_(std::move(accessToken)),
      ownedClient_(std::make_unique<HttpClient>()) {
    httpPost_ = [this](const std::string& url, const std::string& body,
                       const std::vector<std::pair<std::string, std::string>>& headers,
                       int timeoutSeconds) {
        std::lock_guard<std::mutex> lg(clientMutex_);
        return ownedClient_->post(url, body, headers, timeoutSeconds);
    };
}

ExpoPushProvider::ExpoPushProvider(Database& db, std::string accessToken, HttpPostFn postFn)
    : db_(db), accessToken_(std::move(accessToken)), httpPost_(std::move(postFn)) {}

ExpoPushProvider::~ExpoPushProvider() {
    std::unique_lock<std::mutex> lk(doneMutex_);
    doneCv_.wait(lk, [this] { return inFlight_ == 0; });
}

std::future<void> ExpoPushProvider::send(int userId,
                                          const std::string& title,
                                          const std::string& body,
                                          const JsonValue& data) {
    {
        std::lock_guard<std::mutex> lg(doneMutex_);
        ++inFlight_;
    }
    return std::async(std::launch::async,
                      [this, userId, title, body, data]() {
                          // Decrement + wake the destructor even if sendSync throws.
                          struct Guard {
                              ExpoPushProvider* self_;
                              ~Guard() {
                                  std::lock_guard<std::mutex> lg(self_->doneMutex_);
                                  if (--self_->inFlight_ == 0) self_->doneCv_.notify_all();
                              }
                          } guard{this};
                          sendSync(userId, title, body, data);
                      });
}

std::vector<std::string> ExpoPushProvider::fetchExpoTokens(int userId) {
    auto rows = db_.query(
        "SELECT token FROM device_tokens "
        "WHERE user_id = $1 AND provider = 'expo'",
        {std::to_string(userId)});

    std::vector<std::string> tokens;
    tokens.reserve(rows.size());
    for (const auto& row : rows) {
        tokens.push_back(row.get("token"));
    }
    return tokens;
}

HttpClientResponse ExpoPushProvider::postWithRetry(const std::string& body) {
    std::vector<std::pair<std::string, std::string>> headers = {
        {"Content-Type", "application/json"},
        {"Accept", "application/json"},
        {"Authorization", "Bearer " + accessToken_},
    };

    HttpClientResponse response;
    for (int attempt = 0; attempt < MAX_RETRIES; ++attempt) {
        response = httpPost_(apiUrl_, body, headers, 10);

        if (response.statusCode == 200) {
            return response;
        }

        const bool retriable = (response.statusCode == 0) ||
                               (response.statusCode >= 500 && response.statusCode < 600);
        if (!retriable) {
            return response;
        }

        if (attempt + 1 < MAX_RETRIES) {
            // Exponential backoff between retry attempts (capped at 8s); avoids
            // hammering Expo on transient 5xx/network failures. Tests pin
            // retryBackoffMs_=0 via setRetryBackoffMsForTesting() to skip the wait.
            int sleepMs = std::min(retryBackoffMs_ * (1 << attempt), 8000);
            if (sleepMs > 0) {
                std::this_thread::sleep_for(std::chrono::milliseconds(sleepMs));
            }
        }
    }
    return response;
}

void ExpoPushProvider::handleReceipt(const std::string& token, const JsonValue& receipt) {
    if (!receipt.is_object()) return;
    if (receipt.value("status", std::string()) != "error") return;

    std::string errorCode;
    if (receipt.contains("details") && receipt["details"].is_object()) {
        errorCode = receipt["details"].value("error", std::string());
    }

    if (errorCode == "DeviceNotRegistered") {
        db_.execute("DELETE FROM device_tokens WHERE token = $1", {token});
        Logger::info("push", "Pruned dead device token",
                     {{"token_prefix", truncate(token, 12)}});
    } else {
        Logger::warn("push", "Expo receipt error",
                     {{"token_prefix", truncate(token, 12)},
                      {"error", errorCode},
                      {"message", receipt.value("message", std::string())}});
    }
}

void ExpoPushProvider::sendSync(int userId,
                                 const std::string& title,
                                 const std::string& body,
                                 const JsonValue& data) {
    auto tokens = fetchExpoTokens(userId);
    if (tokens.empty()) return;

    if (accessToken_.empty()) {
        Logger::warn("push", "EXPO_ACCESS_TOKEN not configured; skipping dispatch",
                     {{"user_id", userId}, {"token_count", static_cast<int>(tokens.size())}});
        return;
    }

    for (size_t offset = 0; offset < tokens.size(); offset += BATCH_SIZE) {
        const size_t end = std::min(offset + static_cast<size_t>(BATCH_SIZE), tokens.size());
        dispatchBatch(userId, tokens, offset, end, title, body, data);
    }
}

void ExpoPushProvider::dispatchBatch(int userId,
                                      const std::vector<std::string>& tokens,
                                      size_t offset, size_t end,
                                      const std::string& title,
                                      const std::string& body,
                                      const JsonValue& data) {
    JsonValue payload = JsonValue::array();
    for (size_t i = offset; i < end; ++i) {
        JsonValue msg;
        msg["to"] = tokens[i];
        msg["title"] = title;
        msg["body"] = body;
        msg["data"] = data;
        msg["sound"] = "default";
        msg["priority"] = "high";
        payload.push_back(std::move(msg));
    }

    HttpClientResponse response = postWithRetry(Json::serialize(payload));
    const size_t batchLen = end - offset;

    if (response.statusCode == 0) {
        Logger::warn("push", "Expo dispatch failed (network)",
                     {{"user_id", userId}, {"batch_size", static_cast<int>(batchLen)}});
        return;
    }
    if (response.statusCode != 200) {
        Logger::warn("push", "Expo dispatch HTTP error",
                     {{"user_id", userId},
                      {"status", response.statusCode},
                      {"body_prefix", truncate(response.body, 200)}});
        return;
    }

    JsonValue parsed;
    try {
        parsed = JsonValue::parse(response.body);
    } catch (const std::exception& e) {
        Logger::warn("push", "Expo response not JSON",
                     {{"user_id", userId}, {"error", std::string(e.what())}});
        return;
    }

    if (!parsed.is_object() || !parsed.contains("data") || !parsed["data"].is_array()) {
        return;
    }

    const auto& receipts = parsed["data"];
    if (receipts.size() != batchLen) {
        Logger::warn("push", "Expo receipt count mismatch",
                     {{"user_id", userId},
                      {"expected", static_cast<int>(batchLen)},
                      {"actual", static_cast<int>(receipts.size())}});
        return;
    }

    for (size_t i = 0; i < batchLen; ++i) {
        handleReceipt(tokens[offset + i], receipts[i]);
    }
}

} // namespace forge
