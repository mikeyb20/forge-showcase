#pragma once

#include "../util/HttpClient.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include <nlohmann/json.hpp>

namespace forge {

using JsonValue = nlohmann::json;
class BackgroundWorker;

// Daily exchange rates from the Bank of Canada Valet API (no key, official,
// published once a business day). Only the FX{CCY}CAD series are allowed; the
// widget credits the Bank of Canada.
class ExchangeRateService {
public:
    static constexpr const char* kDefaultValetUrl = "https://www.bankofcanada.ca/valet";
    static constexpr const char* kDefaultSeries = "FXUSDCAD";
    static constexpr int kDefaultCacheTtlSeconds = 6 * 60 * 60;
    // Runs on the event loop, so keep the upstream call short.
    static constexpr int kHttpTimeoutSeconds = 4;
    // After a failed refresh, keep serving the stale value this long before
    // trying the Bank again, so an outage does not cost 4 s per request.
    static constexpr int kFailureRetrySeconds = 60;
    // Batch read (D-47): at most this many series per call.
    static constexpr size_t kMaxBatchSeries = 24;
    // Total time a batch may spend on upstream calls. Each upstream call gets
    // min(kHttpTimeoutSeconds, what is left); once the budget is used, the rest
    // are answered from the cache only, so 24 uncached series cannot hold the
    // event loop for 24 x 4 s.
    static constexpr int kBatchBudgetSeconds = 6;

    using Clock = std::function<std::chrono::steady_clock::time_point()>;

    // The URL is configurable only for tests (fx_valet_url).
    explicit ExchangeRateService(std::string valetUrl = kDefaultValetUrl,
                                 int cacheTtlSeconds = kDefaultCacheTtlSeconds,
                                 Clock clock = nullptr);

    // {series, base, quote:"CAD", rate, date, previous_rate|null,
    //  previous_date|null, change|null, source:"Bank of Canada", stale}.
    // BadRequest (series not FX???CAD), NotFound (the Bank has no such
    // series), BadGateway (network/HTTP/parse failure and nothing cached).
    SvcResult<JsonValue> getRate(const std::string& series = kDefaultSeries);

    // "FXUSDCAD,FXEURCAD" -> list in the given order, blanks dropped,
    // duplicates removed. BadRequest when empty, when one entry is not
    // FX???CAD, or when more than kMaxBatchSeries remain.
    static SvcResult<std::vector<std::string>> parseSeriesList(const std::string& csv);

    // One entry per series, in order: getRate's shape, or {series, error} when
    // that series failed (one failure never fails the others). Series left
    // after the time budget is spent are served from the cache (stale=true if
    // expired) or answered {series, error:"unavailable"}. Expects a list from
    // parseSeriesList.
    JsonValue getRates(const std::vector<std::string>& series);

    // Item 18: refreshes run on this worker (AppContext's shared one). Unset (tests,
    // tools), the peek reads fall back to getRate()/getRates() on the caller's thread.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // Event-loop read that never waits on the Bank:
    // - ok(value): cached rate (stale=true once past its TTL, or after a failed refresh);
    // - ok(nullopt): nothing cached yet; a refresh is queued, ask again shortly;
    // - err: bad series, or the last refresh failed within kFailureRetrySeconds and there
    //   is nothing cached.
    // A missing or expired value queues one background refresh per series.
    SvcResult<std::optional<JsonValue>> peekRate(const std::string& series = kDefaultSeries);

    // peekRate for each series (from parseSeriesList), in order: the rate, {series, error},
    // or {series, pending: true}. `pending` is set when any entry is pending.
    JsonValue peekRates(const std::vector<std::string>& series, bool& pending);

    // Queue refreshes for cached series that expire within `ahead` (scheduler warm-up).
    int warm(std::chrono::seconds ahead);

    // ^FX[A-Z]{3}CAD$
    static bool isAllowedSeries(const std::string& series);
    // Parse a Valet observations reply into the response shape (stale=false).
    // Observations are sorted by date here; the Bank's order is not relied on.
    static SvcResult<JsonValue> parseObservations(const std::string& body,
                                                  const std::string& series);

private:
    // force: skip the fresh-cache check (background refresh and warm-up).
    SvcResult<JsonValue> fetchRate(const std::string& series, int timeoutSeconds,
                                   bool force = false);
    void queueRefresh(const std::string& series);
    // Cached value without any upstream call: as is while fresh, stale=true
    // once expired; nullopt when nothing is cached.
    std::optional<JsonValue> cachedOnly(const std::string& series);

    struct CacheEntry {
        JsonValue data;
        std::chrono::steady_clock::time_point expiresAt;
    };

    HttpClient httpClient_;
    std::mutex clientMutex_;  // HttpClient wraps one curl handle; not thread-safe
    std::string valetUrl_;
    int cacheTtlSeconds_;
    Clock clock_;
    std::mutex cacheMutex_;
    std::unordered_map<std::string, CacheEntry> cache_;
    struct Failure {
        ServiceError error;
        std::chrono::steady_clock::time_point retryAt;
    };
    std::unordered_map<std::string, Failure> failures_;  // nothing cached and it failed
    BackgroundWorker* worker_ = nullptr;
};

} // namespace forge
