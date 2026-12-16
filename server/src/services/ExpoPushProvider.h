#pragma once

#include "PushService.h"
#include "../db/Database.h"
#include "../util/HttpClient.h"
#include "../util/Json.h"

#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace forge {

class ExpoPushProvider : public PushService {
public:
    using HttpPostFn = std::function<HttpClientResponse(
        const std::string& url, const std::string& body,
        const std::vector<std::pair<std::string, std::string>>& headers,
        int timeoutSeconds)>;

    // Production constructor: owns an internal HttpClient.
    ExpoPushProvider(Database& db, std::string accessToken);

    // Test constructor: injects an HTTP POST function (e.g. mocked).
    ExpoPushProvider(Database& db, std::string accessToken, HttpPostFn postFn);

    ~ExpoPushProvider() override;

    std::future<void> send(int userId,
                           const std::string& title,
                           const std::string& body,
                           const JsonValue& data) override;

    static constexpr int BATCH_SIZE = 100;
    static constexpr int MAX_RETRIES = 3;

    // Test hook: zero out backoff sleeps so retry tests don't take seconds.
    void setRetryBackoffMsForTesting(int ms) { retryBackoffMs_ = ms; }

private:
    void sendSync(int userId,
                  const std::string& title,
                  const std::string& body,
                  const JsonValue& data);

    std::vector<std::string> fetchExpoTokens(int userId);
    HttpClientResponse postWithRetry(const std::string& body);
    void dispatchBatch(int userId,
                       const std::vector<std::string>& tokens,
                       size_t offset, size_t end,
                       const std::string& title,
                       const std::string& body,
                       const JsonValue& data);
    void handleReceipt(const std::string& token, const JsonValue& receipt);

    Database& db_;
    std::string accessToken_;
    HttpPostFn httpPost_;
    std::unique_ptr<HttpClient> ownedClient_;
    std::mutex clientMutex_;
    std::string apiUrl_ = "https://exp.host/--/api/v2/push/send";
    int retryBackoffMs_ = 1000;

    // Tracks in-flight async send() tasks so the destructor can join them before
    // members are torn down (prevents use-after-free at shutdown — see audit BUG #1).
    int inFlight_ = 0;
    std::mutex doneMutex_;
    std::condition_variable doneCv_;
};

} // namespace forge
