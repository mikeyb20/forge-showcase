#pragma once

#include "../util/HttpClient.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

#include <nlohmann/json.hpp>

namespace forge {

using JsonValue = nlohmann::json;
class BackgroundWorker;

// Weather via Open-Meteo (no API key). Free use is non-commercial and under
// 10,000 calls a day; data is CC-BY 4.0 and geocoding needs the GeoNames
// credit, which the dashboard widget shows.
class WeatherService {
public:
    static constexpr const char* kDefaultForecastUrl = "https://api.open-meteo.com/v1/forecast";
    static constexpr const char* kDefaultGeocodeUrl = "https://geocoding-api.open-meteo.com/v1/search";
    static constexpr int kGeocodeCacheTtlSeconds = 24 * 60 * 60;
    // After a failed background refresh, wait this long before trying the upstream again
    // (a stale value is served meanwhile; with nothing cached, the failure is the answer).
    static constexpr int kFailureRetrySeconds = 60;

    // The URLs are configurable only for tests and self-hosted Open-Meteo.
    explicit WeatherService(int cacheTtlSeconds = 1800,
                            std::string forecastUrl = kDefaultForecastUrl,
                            std::string geocodeUrl = kDefaultGeocodeUrl);

    // BadRequest (no location), NotFound (no geocoding match), BadGateway
    // (network/HTTP/parse failures). `units` is "metric" or "imperial".
    // Blocking: may make two upstream calls (geocode, forecast). Never call it on the event
    // loop once a worker is set; use peek(). Results carry "cached" and "stale": false.
    SvcResult<JsonValue> getWeather(const std::string& location, const std::string& units = "metric");

    // Item 18: refreshes run on this worker (AppContext's shared one). Unset (tests, tools),
    // peek() falls back to getWeather() on the caller's thread.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // Event-loop read that never waits on the network:
    // - ok(value): cached weather ("cached": true; "stale": true once past its TTL);
    // - ok(nullopt): nothing cached yet; a refresh is queued, ask again shortly;
    // - err: bad input, or the last refresh failed within kFailureRetrySeconds and there is
    //   no value to fall back on.
    // A missing or stale value queues one background refresh (one per location and units,
    // however many ask).
    SvcResult<std::optional<JsonValue>> peek(const std::string& location,
                                             const std::string& units = "metric");

    // Queue refreshes for cached entries that expire within `ahead` (scheduler warm-up, so
    // a widget rarely sees a miss). Returns how many were queued.
    int warm(std::chrono::seconds ahead);

    struct Condition {
        const char* text;   // short label, e.g. "Partly cloudy"
        const char* icon;   // OpenWeatherMap-style code without d/n, e.g. "03"
    };
    // WMO weather_code → short condition + icon code the widget's ICON_MAP knows.
    static Condition mapWeatherCode(int code);

private:
    struct GeoEntry {
        double latitude = 0.0;
        double longitude = 0.0;
        std::string label;
        std::chrono::steady_clock::time_point expiresAt;
    };
    struct CacheEntry {
        JsonValue data;
        std::chrono::steady_clock::time_point expiresAt;
    };

    SvcResult<GeoEntry> geocode(const std::string& location);
    HttpClientResponse fetch(const std::string& url);
    // The upstream part of getWeather (no cache check); fills the cache on success.
    SvcResult<JsonValue> fetchFresh(const std::string& location, const std::string& units,
                                    const std::string& cacheKey);
    // Queue fetchFresh on the worker unless a recent failure says wait (cacheMutex_ not held).
    void queueRefresh(const std::string& location, const std::string& units,
                      const std::string& cacheKey);
    struct Failure {
        ServiceError error;
        std::chrono::steady_clock::time_point retryAt;
    };

    HttpClient httpClient_;
    std::mutex clientMutex_;  // HttpClient wraps one curl handle; not thread-safe
    int cacheTtlSeconds_;
    std::string forecastUrl_;
    std::string geocodeUrl_;
    mutable std::mutex cacheMutex_;
    std::unordered_map<std::string, CacheEntry> cache_;
    std::unordered_map<std::string, GeoEntry> geoCache_;
    std::unordered_map<std::string, Failure> failures_;  // by cache key, guarded by cacheMutex_
    BackgroundWorker* worker_ = nullptr;
};

} // namespace forge
