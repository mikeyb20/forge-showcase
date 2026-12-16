#include "WeatherService.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <cctype>
#include <utility>
#include <vector>

namespace forge {

namespace {

constexpr const char* kCurrentVars =
    "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,is_day";
constexpr const char* kDailyVars = "weather_code,temperature_2m_max,temperature_2m_min";
constexpr int kForecastDays = 5;

std::string buildUrl(const std::string& base,
                     const std::vector<std::pair<std::string, std::string>>& params) {
    std::string url = base;
    char sep = (base.find('?') == std::string::npos) ? '?' : '&';
    for (const auto& [key, value] : params) {
        url += sep;
        url += key;
        url += '=';
        url += StringUtil::urlEncode(value);
        sep = '&';
    }
    return url;
}

// Open-Meteo sends null for a variable it has no value for; treat it as `def`.
double numOr(const JsonValue& obj, const char* key, double def) {
    auto it = obj.find(key);
    return (it != obj.end() && it->is_number()) ? it->get<double>() : def;
}

double numAt(const JsonValue& obj, const char* key, size_t i, double def) {
    auto it = obj.find(key);
    if (it == obj.end() || !it->is_array() || i >= it->size()) return def;
    const auto& v = (*it)[i];
    return v.is_number() ? v.get<double>() : def;
}

std::string strOr(const JsonValue& obj, const char* key) {
    auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

bool isCountryCode(const std::string& s) {
    return s.size() == 2 && std::isalpha(static_cast<unsigned char>(s[0])) &&
           std::isalpha(static_cast<unsigned char>(s[1]));
}

} // namespace

WeatherService::WeatherService(int cacheTtlSeconds, std::string forecastUrl, std::string geocodeUrl)
    : cacheTtlSeconds_(cacheTtlSeconds),
      forecastUrl_(std::move(forecastUrl)),
      geocodeUrl_(std::move(geocodeUrl)) {}

WeatherService::Condition WeatherService::mapWeatherCode(int code) {
    switch (code) {
        case 0: return {"Clear", "01"};
        case 1: return {"Mainly clear", "02"};
        case 2: return {"Partly cloudy", "03"};
        case 3: return {"Overcast", "04"};
        case 45: case 48: return {"Fog", "50"};
        case 51: case 53: case 55: return {"Drizzle", "09"};
        case 56: case 57: return {"Freezing drizzle", "09"};
        case 61: case 63: case 65: return {"Rain", "10"};
        case 66: case 67: return {"Freezing rain", "10"};
        case 71: case 73: case 75: return {"Snow", "13"};
        case 77: return {"Snow grains", "13"};
        case 80: case 81: case 82: return {"Rain showers", "09"};
        case 85: case 86: return {"Snow showers", "13"};
        case 95: return {"Thunderstorm", "11"};
        case 96: case 99: return {"Thunderstorm with hail", "11"};
        default: return {"Unknown", "03"};
    }
}

HttpClientResponse WeatherService::fetch(const std::string& url) {
    std::lock_guard<std::mutex> lock(clientMutex_);
    return httpClient_.get(url);
}

SvcResult<WeatherService::GeoEntry> WeatherService::geocode(const std::string& location) {
    // "Toronto, CA" → name "Toronto" + qualifier "CA". A 2-letter qualifier is
    // an ISO country code; anything else picks among results by admin1/country.
    auto comma = location.find(',');
    std::string name = StringUtil::trim(location.substr(0, comma));
    std::string qualifier =
        comma == std::string::npos ? "" : StringUtil::trim(location.substr(comma + 1));
    if (name.empty()) {
        return SvcResult<GeoEntry>::err(ServiceError::badRequest("Location is required"));
    }

    const std::string key = StringUtil::toLower(name) + "," + StringUtil::toLower(qualifier);
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = geoCache_.find(key);
        if (it != geoCache_.end() && std::chrono::steady_clock::now() < it->second.expiresAt) {
            return SvcResult<GeoEntry>::ok(it->second);
        }
    }

    std::vector<std::pair<std::string, std::string>> params = {
        {"name", name}, {"count", "5"}, {"language", "en"}, {"format", "json"}};
    const bool byCountry = isCountryCode(qualifier);
    if (byCountry) {
        std::string cc = qualifier;
        for (auto& c : cc) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
        params.emplace_back("countryCode", cc);
    }

    auto resp = fetch(buildUrl(geocodeUrl_, params));
    if (resp.statusCode != 200) {
        Logger::warn("general", "Weather geocoding failed", {{"status", resp.statusCode}});
        return SvcResult<GeoEntry>::err(ServiceError::badGateway("Failed to look up location"));
    }

    JsonValue data;
    try {
        data = JsonValue::parse(resp.body);
    } catch (...) {
        return SvcResult<GeoEntry>::err(ServiceError::badGateway("Failed to parse geocoding response"));
    }
    if (!data.is_object()) {
        return SvcResult<GeoEntry>::err(ServiceError::badGateway("Failed to parse geocoding response"));
    }
    auto results = data.find("results");
    if (results == data.end() || !results->is_array() || results->empty()) {
        return SvcResult<GeoEntry>::err(ServiceError::notFound("Location not found"));
    }

    const JsonValue* best = nullptr;
    if (!qualifier.empty() && !byCountry) {
        const std::string want = StringUtil::toLower(qualifier);
        for (const auto& r : *results) {
            if (!r.is_object()) continue;
            if (StringUtil::toLower(strOr(r, "admin1")) == want ||
                StringUtil::toLower(strOr(r, "country")) == want) {
                best = &r;
                break;
            }
        }
    }
    if (!best) best = &results->front();
    if (!best->is_object() || !best->contains("latitude") || !best->contains("longitude") ||
        !(*best)["latitude"].is_number() || !(*best)["longitude"].is_number()) {
        return SvcResult<GeoEntry>::err(ServiceError::badGateway("Failed to parse geocoding response"));
    }

    GeoEntry geo;
    geo.latitude = (*best)["latitude"].get<double>();
    geo.longitude = (*best)["longitude"].get<double>();
    geo.label = strOr(*best, "name");
    if (geo.label.empty()) geo.label = name;
    std::string region = strOr(*best, "admin1");
    if (region.empty() || region == geo.label) region = strOr(*best, "country");
    if (!region.empty() && region != geo.label) geo.label += ", " + region;
    geo.expiresAt = std::chrono::steady_clock::now() + std::chrono::seconds(kGeocodeCacheTtlSeconds);

    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        geoCache_[key] = geo;
    }
    return SvcResult<GeoEntry>::ok(std::move(geo));
}

SvcResult<JsonValue> WeatherService::getWeather(const std::string& rawLocation, const std::string& rawUnits) {
    const std::string location = StringUtil::trim(rawLocation);
    if (location.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Location is required"));
    }
    const std::string units = rawUnits == "imperial" ? "imperial" : "metric";
    const std::string cacheKey = StringUtil::toLower(location) + "|" + units;

    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = cache_.find(cacheKey);
        if (it != cache_.end() && std::chrono::steady_clock::now() < it->second.expiresAt) {
            JsonValue result = it->second.data;
            result["cached"] = true;
            return SvcResult<JsonValue>::ok(std::move(result));
        }
    }
    return fetchFresh(location, units, cacheKey);
}

void WeatherService::queueRefresh(const std::string& location, const std::string& units,
                                  const std::string& cacheKey) {
    if (!worker_) return;
    worker_->submit("weather|" + cacheKey, [this, location, units, cacheKey] {
        auto r = fetchFresh(location, units, cacheKey);
        std::lock_guard<std::mutex> lock(cacheMutex_);
        if (r.isOk()) {
            failures_.erase(cacheKey);
        } else {
            failures_[cacheKey] = Failure{
                r.error(), std::chrono::steady_clock::now() +
                               std::chrono::seconds(kFailureRetrySeconds)};
        }
    });
}

SvcResult<std::optional<JsonValue>> WeatherService::peek(const std::string& rawLocation,
                                                         const std::string& rawUnits) {
    using R = SvcResult<std::optional<JsonValue>>;
    const std::string location = StringUtil::trim(rawLocation);
    if (location.empty()) return R::err(ServiceError::badRequest("Location is required"));
    const std::string units = rawUnits == "imperial" ? "imperial" : "metric";
    if (!worker_) {
        auto r = getWeather(location, units);
        if (r.isErr()) return R::err(r.error());
        return R::ok(std::optional<JsonValue>(r.value()));
    }
    const std::string cacheKey = StringUtil::toLower(location) + "|" + units;
    const auto now = std::chrono::steady_clock::now();
    std::optional<JsonValue> value;
    bool wait = false;  // a recent failure: don't ask the upstream again yet
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto f = failures_.find(cacheKey);
        wait = f != failures_.end() && now < f->second.retryAt;
        auto it = cache_.find(cacheKey);
        if (it != cache_.end()) {
            value = it->second.data;
            (*value)["cached"] = true;
            const bool stale = now >= it->second.expiresAt;
            (*value)["stale"] = stale;
            if (!stale) return R::ok(std::move(value));
        } else if (wait) {
            return R::err(f->second.error);
        }
    }
    if (!wait) queueRefresh(location, units, cacheKey);
    return R::ok(std::move(value));
}

int WeatherService::warm(std::chrono::seconds ahead) {
    std::vector<std::string> keys;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        const auto soon = std::chrono::steady_clock::now() + ahead;
        for (const auto& [key, entry] : cache_) {
            if (entry.expiresAt <= soon) keys.push_back(key);
        }
    }
    int queued = 0;
    for (const auto& key : keys) {
        const auto bar = key.rfind('|');
        if (bar == std::string::npos || !worker_) continue;
        if (worker_->busy("weather|" + key)) continue;
        queueRefresh(key.substr(0, bar), key.substr(bar + 1), key);
        ++queued;
    }
    return queued;
}

SvcResult<JsonValue> WeatherService::fetchFresh(const std::string& location,
                                                const std::string& units,
                                                const std::string& cacheKey) {
    auto geoResult = geocode(location);
    if (geoResult.isErr()) {
        return SvcResult<JsonValue>::err(geoResult.error());
    }
    const GeoEntry& geo = geoResult.value();

    std::vector<std::pair<std::string, std::string>> params = {
        {"latitude", std::to_string(geo.latitude)},
        {"longitude", std::to_string(geo.longitude)},
        {"current", kCurrentVars},
        {"daily", kDailyVars},
        {"timezone", "auto"},
        {"forecast_days", std::to_string(kForecastDays)},
    };
    if (units == "imperial") params.emplace_back("temperature_unit", "fahrenheit");

    auto resp = fetch(buildUrl(forecastUrl_, params));
    if (resp.statusCode != 200) {
        Logger::warn("general", "Weather forecast fetch failed", {{"status", resp.statusCode}});
        return SvcResult<JsonValue>::err(ServiceError::badGateway("Failed to fetch weather data"));
    }

    JsonValue current = JsonValue::object();
    JsonValue forecast = JsonValue::array();
    try {
        JsonValue data = JsonValue::parse(resp.body);
        if (!data.is_object() || !data.contains("current") || !data["current"].is_object()) {
            return SvcResult<JsonValue>::err(ServiceError::badGateway("Failed to parse weather response"));
        }
        const JsonValue& cur = data["current"];
        const bool isDay = numOr(cur, "is_day", 1.0) != 0.0;
        const auto cond = mapWeatherCode(static_cast<int>(numOr(cur, "weather_code", -1.0)));
        current["temp"] = numOr(cur, "temperature_2m", 0.0);
        current["feels_like"] = numOr(cur, "apparent_temperature", 0.0);
        current["humidity"] = static_cast<int>(numOr(cur, "relative_humidity_2m", 0.0));
        current["conditions"] = cond.text;
        current["icon"] = std::string(cond.icon) + (isDay ? "d" : "n");
        current["location"] = geo.label;

        auto daily = data.find("daily");
        if (daily != data.end() && daily->is_object() && daily->contains("time") &&
            (*daily)["time"].is_array()) {
            const auto& times = (*daily)["time"];
            for (size_t i = 0; i < times.size() && i < static_cast<size_t>(kForecastDays); ++i) {
                if (!times[i].is_string()) continue;
                const auto dayCond =
                    mapWeatherCode(static_cast<int>(numAt(*daily, "weather_code", i, -1.0)));
                JsonValue day = JsonValue::object();
                day["date"] = times[i].get<std::string>();
                day["temp_min"] = numAt(*daily, "temperature_2m_min", i, 0.0);
                day["temp_max"] = numAt(*daily, "temperature_2m_max", i, 0.0);
                day["conditions"] = dayCond.text;
                day["icon"] = std::string(dayCond.icon) + "d";
                forecast.push_back(std::move(day));
            }
        }
    } catch (...) {
        return SvcResult<JsonValue>::err(ServiceError::badGateway("Failed to parse weather response"));
    }

    JsonValue result = JsonValue::object();
    result["current"] = std::move(current);
    result["forecast"] = std::move(forecast);
    result["cached"] = false;
    result["stale"] = false;

    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        CacheEntry entry;
        entry.data = result;
        entry.expiresAt = std::chrono::steady_clock::now() + std::chrono::seconds(cacheTtlSeconds_);
        cache_[cacheKey] = std::move(entry);
    }

    Logger::debug("general", "Fetched weather data", {{"location", location}, {"units", units}});
    return SvcResult<JsonValue>::ok(std::move(result));
}

} // namespace forge
