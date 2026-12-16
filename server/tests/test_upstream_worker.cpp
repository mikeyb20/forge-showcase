// Fix-list item 18: weather and exchange-rate lookups never run on the event loop. The
// shared BackgroundWorker does the upstream calls; the event-loop reads (peek) only read
// the cache, answer "pending" on a miss, and queue one refresh per key.
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <stdexcept>
#include <string>
#include <thread>

#include "services/ExchangeRateService.h"
#include "services/WeatherService.h"
#include "util/BackgroundWorker.h"

#include "http_test_helpers.h"

using forge::BackgroundWorker;
using forge::ErrorCode;
using forge::ExchangeRateService;
using forge::JsonValue;
using forge::WeatherService;
using forge::test::StubHttpServer;
using namespace std::chrono_literals;

namespace {

template <typename Pred>
bool waitFor(Pred pred, std::chrono::milliseconds limit = 15s) {
    const auto end = std::chrono::steady_clock::now() + limit;
    while (std::chrono::steady_clock::now() < end) {
        if (pred()) return true;
        std::this_thread::sleep_for(5ms);
    }
    return pred();
}

// How long one call took, in ms.
template <typename F>
long long timedMs(F&& f) {
    const auto t0 = std::chrono::steady_clock::now();
    f();
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0)
        .count();
}

constexpr long long kFastMs = 20;  // what an event-loop read may take, at most

const char* kGeo = R"({"results":[{"name":"Toronto","latitude":43.7,"longitude":-79.4,"country":"Canada","admin1":"Ontario"}]})";
const char* kForecast = R"({"current":{"temperature_2m":5.0,"relative_humidity_2m":60,"apparent_temperature":3.0,"weather_code":0,"is_day":1},
  "daily":{"time":["2026-12-09"],"weather_code":[0],"temperature_2m_max":[6.0],"temperature_2m_min":[1.0]}})";
const char* kUsd = R"({"observations":[{"d":"2026-12-08","FXUSDCAD":{"v":"1.3900"}},{"d":"2026-12-07","FXUSDCAD":{"v":"1.3850"}}]})";

// Open-Meteo stand-in that takes `delayMs` per request and counts them.
struct SlowWeather {
    std::atomic<int> delayMs{1500};
    std::atomic<int> forecastStatus{200};
    std::atomic<int> geoStatus{200};
    std::atomic<int> hits{0};
    StubHttpServer server{[this](const std::string& target) -> StubHttpServer::Reply {
        ++hits;
        std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        if (target.rfind("/v1/search", 0) == 0) return {geoStatus.load(), kGeo};
        if (target.rfind("/v1/forecast", 0) == 0) {
            return {forecastStatus.load(), forecastStatus.load() == 200 ? kForecast : "{}"};
        }
        return {404, "{}"};
    }};
};

struct SlowValet {
    std::atomic<int> delayMs{1500};
    std::atomic<int> status{200};
    std::atomic<int> hits{0};
    StubHttpServer server{[this](const std::string&) -> StubHttpServer::Reply {
        ++hits;
        std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        return {status.load(), status.load() == 200 ? kUsd : "{}"};
    }};
};

struct Clock {
    std::atomic<int64_t> seconds{0};
    ExchangeRateService::Clock fn() {
        return [this] { return std::chrono::steady_clock::time_point(std::chrono::seconds(seconds.load())); };
    }
};

} // namespace

// ─── The worker ─────────────────────────────────────────────

TEST_CASE("Item 18: the background worker runs jobs in order and de-duplicates keys",
          "[upstream][unit]") {
    BackgroundWorker w("test", 4);
    std::atomic<bool> release{false};
    std::atomic<int> ran{0};
    std::string order;
    std::mutex orderMutex;
    auto job = [&](const char* tag) {
        return [&, tag] {
            while (!release.load()) std::this_thread::sleep_for(1ms);
            std::lock_guard<std::mutex> lk(orderMutex);
            order += tag;
            ++ran;
        };
    };
    CHECK(w.submit("a", job("a")) == BackgroundWorker::Submit::Queued);
    REQUIRE(waitFor([&] { return w.queued() == 0; }));  // "a" is running, holding the thread
    CHECK(w.busy("a"));
    CHECK(w.submit("a", job("x")) == BackgroundWorker::Submit::Duplicate);  // running
    CHECK(w.submit("b", job("b")) == BackgroundWorker::Submit::Queued);
    CHECK(w.submit("b", job("x")) == BackgroundWorker::Submit::Duplicate);  // queued
    CHECK(w.submit("c", job("c")) == BackgroundWorker::Submit::Queued);
    CHECK(w.submit("d", job("d")) == BackgroundWorker::Submit::Queued);
    CHECK(w.submit("e", job("e")) == BackgroundWorker::Submit::Queued);
    CHECK(w.submit("f", job("f")) == BackgroundWorker::Submit::Full);  // 4 queued
    release = true;
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(order == "abcde");
    CHECK_FALSE(w.busy("a"));
    // A key can be queued again once its job is done.
    CHECK(w.submit("a", [] {}) == BackgroundWorker::Submit::Queued);
    REQUIRE(waitFor([&] { return w.idle(); }));
}

TEST_CASE("Item 18: a job that throws doesn't stop the worker; stop drops queued jobs",
          "[upstream][unit]") {
    BackgroundWorker w("test");
    std::atomic<int> ran{0};
    w.submit("boom", [] { throw std::runtime_error("boom"); });
    w.submit("ok", [&] { ++ran; });
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(ran == 1);

    std::atomic<bool> release{false};
    std::atomic<bool> started{false};
    w.submit("slow", [&] {
        started = true;
        while (!release.load()) std::this_thread::sleep_for(1ms);
        ++ran;
    });
    w.submit("dropped", [&] { ran += 100; });
    // Stop only once "slow" is running: stopping before the thread picks it up
    // would drop it too (seen once in a loaded gate run).
    REQUIRE(waitFor([&] { return started.load(); }));
    std::thread stopper([&] { w.stop(); });
    std::this_thread::sleep_for(20ms);
    release = true;
    stopper.join();
    CHECK(ran == 2);  // the running job finished; the queued one never ran
    CHECK(w.submit("late", [] {}) == BackgroundWorker::Submit::Stopped);
}

// ─── Weather ────────────────────────────────────────────────

TEST_CASE("Item 18: weather peek never waits on a slow upstream", "[upstream][weather]") {
    SlowWeather stub;
    REQUIRE(stub.server.ok());
    BackgroundWorker w("test");
    // 1 s TTL so the test can see a value go stale.
    WeatherService svc(1, stub.server.baseUrl() + "/v1/forecast", stub.server.baseUrl() + "/v1/search");
    svc.setWorker(&w);

    // Nothing cached: pending at once, one refresh however many ask.
    forge::SvcResult<std::optional<JsonValue>> r = forge::SvcResult<std::optional<JsonValue>>::ok(std::nullopt);
    CHECK(timedMs([&] { r = svc.peek("Toronto"); }) < kFastMs);
    REQUIRE(r.isOk());
    CHECK_FALSE(r.value().has_value());
    CHECK(timedMs([&] { r = svc.peek("toronto"); }) < kFastMs);
    CHECK_FALSE(r.value().has_value());
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == 2);  // geocode + forecast, once

    // Fresh: the value, from the cache.
    CHECK(timedMs([&] { r = svc.peek("Toronto"); }) < kFastMs);
    REQUIRE(r.isOk());
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["current"]["temp"] == 5.0);
    CHECK((*r.value())["cached"] == true);
    CHECK((*r.value())["stale"] == false);

    // Stale: still the value, marked stale, at once; a refresh is queued. It fails, and the
    // stale value stays.
    std::this_thread::sleep_for(1100ms);
    stub.forecastStatus = 500;
    CHECK(timedMs([&] { r = svc.peek("Toronto"); }) < kFastMs);
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["stale"] == true);
    REQUIRE(waitFor([&] { return w.idle(); }));
    const int afterFailure = stub.hits.load();
    r = svc.peek("Toronto");
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["stale"] == true);
    CHECK((*r.value())["current"]["temp"] == 5.0);
    // Within the failure window it doesn't ask the upstream again.
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == afterFailure);
}

TEST_CASE("Item 18: a weather lookup that fails with nothing cached answers its error",
          "[upstream][weather]") {
    SlowWeather stub;
    stub.delayMs = 50;
    stub.geoStatus = 500;
    BackgroundWorker w("test");
    WeatherService svc(1800, stub.server.baseUrl() + "/v1/forecast", stub.server.baseUrl() + "/v1/search");
    svc.setWorker(&w);
    auto first = svc.peek("Atlantis");
    REQUIRE(first.isOk());
    CHECK_FALSE(first.value().has_value());
    REQUIRE(waitFor([&] { return w.idle(); }));
    auto second = svc.peek("Atlantis");
    REQUIRE(second.isErr());
    CHECK(second.error().code == ErrorCode::BadGateway);
    CHECK(svc.peek("").error().code == ErrorCode::BadRequest);
}

TEST_CASE("Item 18: weather warm-up refreshes entries about to expire", "[upstream][weather]") {
    SlowWeather stub;
    stub.delayMs = 10;
    BackgroundWorker w("test");
    WeatherService svc(600, stub.server.baseUrl() + "/v1/forecast", stub.server.baseUrl() + "/v1/search");
    svc.setWorker(&w);
    svc.peek("Toronto");
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(svc.warm(std::chrono::seconds(60)) == 0);   // expires in 10 min
    CHECK(svc.warm(std::chrono::seconds(900)) == 1);  // within 15 min: refresh
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == 3);  // geocode + forecast, then the forecast again (geocode cached)
}

// ─── Exchange rates ─────────────────────────────────────────

TEST_CASE("Item 18: rate peek never waits on a slow Bank", "[upstream][fx]") {
    SlowValet stub;
    REQUIRE(stub.server.ok());
    Clock clock;
    BackgroundWorker w("test");
    ExchangeRateService svc(stub.server.baseUrl(), 6 * 3600, clock.fn());
    svc.setWorker(&w);

    forge::SvcResult<std::optional<JsonValue>> r = forge::SvcResult<std::optional<JsonValue>>::ok(std::nullopt);
    CHECK(timedMs([&] { r = svc.peekRate("FXUSDCAD"); }) < kFastMs);
    REQUIRE(r.isOk());
    CHECK_FALSE(r.value().has_value());
    bool pending = false;
    JsonValue batch;
    CHECK(timedMs([&] { batch = svc.peekRates({"FXUSDCAD"}, pending); }) < kFastMs);
    CHECK(pending);
    CHECK(batch[0] == JsonValue{{"series", "FXUSDCAD"}, {"pending", true}});
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == 1);

    r = svc.peekRate("FXUSDCAD");
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["rate"] == 1.39);
    CHECK((*r.value())["stale"] == false);
    batch = svc.peekRates({"FXUSDCAD"}, pending);
    CHECK_FALSE(pending);
    CHECK(batch[0]["rate"] == 1.39);

    // Past the TTL: stale at once, one refresh; the Bank is down, so the stale value stays.
    clock.seconds = 7 * 3600;
    stub.status = 500;
    CHECK(timedMs([&] { r = svc.peekRate("FXUSDCAD"); }) < kFastMs);
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["stale"] == true);
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == 2);
    r = svc.peekRate("FXUSDCAD");
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["stale"] == true);
    CHECK((*r.value())["rate"] == 1.39);
    REQUIRE(waitFor([&] { return w.idle(); }));
    CHECK(stub.hits == 2);  // within the failure window: not asked again

    // Nothing cached and the Bank down: pending once, then the error.
    auto gbp = svc.peekRate("FXGBPCAD");
    CHECK_FALSE(gbp.value().has_value());
    REQUIRE(waitFor([&] { return w.idle(); }));
    auto gbpAgain = svc.peekRate("FXGBPCAD");
    REQUIRE(gbpAgain.isErr());
    CHECK(gbpAgain.error().code == ErrorCode::BadGateway);
    batch = svc.peekRates({"FXUSDCAD", "FXGBPCAD"}, pending);
    CHECK_FALSE(pending);
    CHECK(batch[1]["error"].is_string());
    CHECK(svc.peekRate("FXCADUSD").error().code == ErrorCode::BadRequest);
}

TEST_CASE("Item 18: without a worker, peek reads as before (tests, tools)", "[upstream][fx]") {
    SlowValet stub;
    stub.delayMs = 0;
    Clock clock;
    ExchangeRateService svc(stub.server.baseUrl(), 6 * 3600, clock.fn());
    auto r = svc.peekRate("FXUSDCAD");
    REQUIRE(r.isOk());
    REQUIRE(r.value().has_value());
    CHECK((*r.value())["rate"] == 1.39);
}
