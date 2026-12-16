#include "ExchangeRateService.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdlib>
#include <optional>
#include <utility>
#include <vector>

namespace forge {

namespace {

constexpr const char* kSource = "Bank of Canada";

bool isIsoDate(const std::string& d) {
    if (d.size() != 10 || d[4] != '-' || d[7] != '-') return false;
    for (size_t i : {0u, 1u, 2u, 3u, 5u, 6u, 8u, 9u}) {
        if (!std::isdigit(static_cast<unsigned char>(d[i]))) return false;
    }
    return true;
}

// Valet sends values as strings ("1.3950"); accept a JSON number too.
std::optional<double> parseRate(const JsonValue& v) {
    double out = 0.0;
    if (v.is_number()) {
        out = v.get<double>();
    } else if (v.is_string()) {
        const std::string s = v.get<std::string>();
        if (s.empty()) return std::nullopt;
        errno = 0;
        char* end = nullptr;
        out = std::strtod(s.c_str(), &end);
        if (errno != 0 || end != s.c_str() + s.size()) return std::nullopt;
    } else {
        return std::nullopt;
    }
    if (!std::isfinite(out) || out <= 0.0) return std::nullopt;
    return out;
}

// Rates have 4 significant decimals (more for JPY); drop float noise.
double roundTo(double v, int decimals) {
    const double f = std::pow(10.0, decimals);
    return std::round(v * f) / f;
}

} // namespace

ExchangeRateService::ExchangeRateService(std::string valetUrl, int cacheTtlSeconds, Clock clock)
    : valetUrl_(std::move(valetUrl)),
      cacheTtlSeconds_(cacheTtlSeconds),
      clock_(clock ? std::move(clock) : Clock([] { return std::chrono::steady_clock::now(); })) {
    while (!valetUrl_.empty() && valetUrl_.back() == '/') valetUrl_.pop_back();
}

bool ExchangeRateService::isAllowedSeries(const std::string& s) {
    if (s.size() != 8 || s.compare(0, 2, "FX") != 0 || s.compare(5, 3, "CAD") != 0) return false;
    for (size_t i = 2; i < 5; ++i) {
        if (s[i] < 'A' || s[i] > 'Z') return false;
    }
    return true;
}

SvcResult<JsonValue> ExchangeRateService::parseObservations(const std::string& body,
                                                            const std::string& series) {
    using Res = SvcResult<JsonValue>;
    const auto bad = [] { return Res::err(ServiceError::badGateway("Unexpected reply from the Bank of Canada")); };

    JsonValue data;
    try {
        data = JsonValue::parse(body);
    } catch (...) {
        return bad();
    }
    if (!data.is_object()) return bad();
    auto obs = data.find("observations");
    if (obs == data.end() || !obs->is_array()) return bad();

    std::vector<std::pair<std::string, double>> points;
    for (const auto& o : *obs) {
        if (!o.is_object()) continue;
        auto d = o.find("d");
        auto s = o.find(series);
        if (d == o.end() || !d->is_string() || s == o.end() || !s->is_object()) continue;
        auto v = s->find("v");
        if (v == s->end()) continue;
        const std::string date = d->get<std::string>();
        auto rate = parseRate(*v);
        if (!isIsoDate(date) || !rate) continue;
        points.emplace_back(date, *rate);
    }
    if (points.empty()) return bad();
    std::sort(points.begin(), points.end(),
              [](const auto& a, const auto& b) { return a.first > b.first; });

    JsonValue out = JsonValue::object();
    out["series"] = series;
    out["base"] = series.substr(2, 3);
    out["quote"] = "CAD";
    out["rate"] = points[0].second;
    out["date"] = points[0].first;
    if (points.size() > 1 && points[1].first != points[0].first) {
        out["previous_rate"] = points[1].second;
        out["previous_date"] = points[1].first;
        out["change"] = roundTo(points[0].second - points[1].second, 8);
    } else {
        out["previous_rate"] = nullptr;
        out["previous_date"] = nullptr;
        out["change"] = nullptr;
    }
    out["source"] = kSource;
    out["stale"] = false;
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> ExchangeRateService::getRate(const std::string& series) {
    return fetchRate(series, kHttpTimeoutSeconds);
}

SvcResult<std::vector<std::string>> ExchangeRateService::parseSeriesList(const std::string& csv) {
    using Res = SvcResult<std::vector<std::string>>;
    std::vector<std::string> out;
    size_t start = 0;
    while (start <= csv.size()) {
        size_t comma = csv.find(',', start);
        if (comma == std::string::npos) comma = csv.size();
        std::string item = csv.substr(start, comma - start);
        const auto notSpace = [](unsigned char c) { return !std::isspace(c); };
        item.erase(item.begin(), std::find_if(item.begin(), item.end(), notSpace));
        item.erase(std::find_if(item.rbegin(), item.rend(), notSpace).base(), item.end());
        start = comma + 1;
        if (item.empty()) continue;
        if (!isAllowedSeries(item)) {
            return Res::err(ServiceError::badRequest(
                "series must be a comma-separated list like FXUSDCAD,FXEURCAD"));
        }
        if (std::find(out.begin(), out.end(), item) != out.end()) continue;
        out.push_back(std::move(item));
        if (out.size() > kMaxBatchSeries) {
            return Res::err(ServiceError::badRequest(
                "at most " + std::to_string(kMaxBatchSeries) + " series per request"));
        }
    }
    if (out.empty()) return Res::err(ServiceError::badRequest("series is required"));
    return Res::ok(std::move(out));
}

std::optional<JsonValue> ExchangeRateService::cachedOnly(const std::string& series) {
    std::lock_guard<std::mutex> lock(cacheMutex_);
    auto it = cache_.find(series);
    if (it == cache_.end()) return std::nullopt;
    JsonValue v = it->second.data;
    if (clock_() >= it->second.expiresAt) v["stale"] = true;
    return v;
}

JsonValue ExchangeRateService::getRates(const std::vector<std::string>& series) {
    const auto start = clock_();
    const auto budget = std::chrono::seconds(kBatchBudgetSeconds);
    JsonValue out = JsonValue::array();
    for (const auto& s : series) {
        const auto left = std::chrono::duration_cast<std::chrono::seconds>(budget - (clock_() - start));
        SvcResult<JsonValue> r = SvcResult<JsonValue>::err(ServiceError::badGateway("unavailable"));
        if (left.count() >= 1) {
            // A fresh cache hit returns without an upstream call, as in getRate.
            r = fetchRate(s, std::min<int>(kHttpTimeoutSeconds, static_cast<int>(left.count())));
        } else if (auto c = cachedOnly(s)) {
            r = SvcResult<JsonValue>::ok(std::move(*c));
        }
        if (r.isOk()) {
            out.push_back(r.value());
        } else {
            out.push_back({{"series", s}, {"error", r.error().message}});
        }
    }
    return out;
}

void ExchangeRateService::queueRefresh(const std::string& series) {
    if (!worker_) return;
    worker_->submit("fx|" + series, [this, series] {
        auto r = fetchRate(series, kHttpTimeoutSeconds, true);
        std::lock_guard<std::mutex> lock(cacheMutex_);
        // fetchRate keeps a stale value itself when it has one; remember only the failures
        // that left nothing to show, so peekRate can answer them without asking again.
        if (r.isOk()) {
            failures_.erase(series);
        } else {
            failures_[series] = Failure{r.error(), clock_() + std::chrono::seconds(kFailureRetrySeconds)};
        }
    });
}

SvcResult<std::optional<JsonValue>> ExchangeRateService::peekRate(const std::string& series) {
    using R = SvcResult<std::optional<JsonValue>>;
    if (!isAllowedSeries(series)) {
        return R::err(ServiceError::badRequest("series must look like FXUSDCAD (FX + currency + CAD)"));
    }
    if (!worker_) {
        auto r = getRate(series);
        if (r.isErr()) return R::err(r.error());
        return R::ok(std::optional<JsonValue>(r.value()));
    }
    std::optional<JsonValue> value;
    bool wait = false;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        const auto now = clock_();
        auto f = failures_.find(series);
        wait = f != failures_.end() && now < f->second.retryAt;
        auto it = cache_.find(series);
        if (it != cache_.end()) {
            value = it->second.data;
            if (now < it->second.expiresAt) return R::ok(std::move(value));
            (*value)["stale"] = true;
        } else if (wait) {
            return R::err(f->second.error);
        }
    }
    if (!wait) queueRefresh(series);
    return R::ok(std::move(value));
}

JsonValue ExchangeRateService::peekRates(const std::vector<std::string>& series, bool& pending) {
    pending = false;
    if (!worker_) return getRates(series);
    JsonValue out = JsonValue::array();
    for (const auto& s : series) {
        auto r = peekRate(s);
        if (r.isErr()) {
            out.push_back({{"series", s}, {"error", r.error().message}});
        } else if (!r.value()) {
            pending = true;
            out.push_back({{"series", s}, {"pending", true}});
        } else {
            out.push_back(*r.value());
        }
    }
    return out;
}

int ExchangeRateService::warm(std::chrono::seconds ahead) {
    if (!worker_) return 0;
    std::vector<std::string> due;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        const auto soon = clock_() + ahead;
        for (const auto& [series, entry] : cache_) {
            if (entry.expiresAt <= soon) due.push_back(series);
        }
    }
    int queued = 0;
    for (const auto& s : due) {
        if (worker_->busy("fx|" + s)) continue;
        queueRefresh(s);
        ++queued;
    }
    return queued;
}

SvcResult<JsonValue> ExchangeRateService::fetchRate(const std::string& series, int timeoutSeconds,
                                                    bool force) {
    using Res = SvcResult<JsonValue>;
    if (!isAllowedSeries(series)) {
        return Res::err(ServiceError::badRequest("series must look like FXUSDCAD (FX + currency + CAD)"));
    }

    std::optional<JsonValue> cached;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = cache_.find(series);
        if (it != cache_.end()) {
            if (!force && clock_() < it->second.expiresAt) return Res::ok(it->second.data);
            cached = it->second.data;
        }
    }

    HttpClientResponse resp;
    {
        std::lock_guard<std::mutex> lock(clientMutex_);
        resp = httpClient_.get(valetUrl_ + "/observations/" + series + "/json?recent=5", {},
                               timeoutSeconds);
    }

    SvcResult<JsonValue> fresh = Res::err(ServiceError::badGateway("Could not reach the Bank of Canada"));
    if (resp.statusCode == 200) {
        fresh = parseObservations(resp.body, series);
    } else if (resp.statusCode == 404) {
        return Res::err(ServiceError::notFound("The Bank of Canada has no series " + series));
    }

    std::lock_guard<std::mutex> lock(cacheMutex_);
    if (fresh.isOk()) {
        cache_[series] = {fresh.value(),
                          clock_() + std::chrono::seconds(cacheTtlSeconds_)};
        Logger::debug("general", "Fetched exchange rate", {{"series", series}});
        return fresh;
    }
    Logger::warn("general", "Exchange rate fetch failed",
                 {{"series", series}, {"status", resp.statusCode},
                  {"error", fresh.error().message}});
    if (!cached) return fresh;
    JsonValue stale = *cached;
    stale["stale"] = true;
    cache_[series] = {stale, clock_() + std::chrono::seconds(kFailureRetrySeconds)};
    return Res::ok(std::move(stale));
}

} // namespace forge
