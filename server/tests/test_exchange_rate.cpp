#include <catch2/catch_test_macros.hpp>
#include <catch2/catch_approx.hpp>

#include <atomic>
#include <chrono>
#include <vector>
#include <string>

#include "services/ExchangeRateService.h"

#include "http_test_helpers.h"

// ExchangeRateService against a local stub standing in for the Bank of
// Canada Valet API: these tests never reach www.bankofcanada.ca.

using forge::ErrorCode;
using forge::ExchangeRateService;
using forge::test::StubHttpServer;

namespace {

// Ascending by date, like Valet's own order; one holiday row with a blank
// value and one row for another series mixed in.
const char* kUsd = R"({
  "terms":{"url":"https://www.bankofcanada.ca/terms/"},
  "seriesDetail":{"FXUSDCAD":{"label":"USD/CAD","description":"US dollar to Canadian dollar daily exchange rate"}},
  "observations":[
    {"d":"2026-11-30","FXUSDCAD":{"v":"1.3990"}},
    {"d":"2026-12-01","FXUSDCAD":{"v":"1.4012"}},
    {"d":"2026-12-02","FXUSDCAD":{"v":""}},
    {"d":"2026-12-04","FXUSDCAD":{"v":"1.3950"}},
    {"d":"2026-12-03","FXUSDCAD":{"v":"1.3975"}},
    {"d":"2026-12-03","FXEURCAD":{"v":"1.6000"}}
  ]})";

struct ValetStub {
    int status = 200;
    std::string body = kUsd;
    StubHttpServer server{[this](const std::string&) -> StubHttpServer::Reply {
        return {status, body};
    }};
};

struct FakeClock {
    int64_t seconds = 0;
    ExchangeRateService::Clock fn() {
        return [this] {
            return std::chrono::steady_clock::time_point(std::chrono::seconds(seconds));
        };
    }
};

} // namespace

TEST_CASE("Exchange rate: only FX???CAD series are allowed", "[fx][unit]") {
    CHECK(ExchangeRateService::isAllowedSeries("FXUSDCAD"));
    CHECK(ExchangeRateService::isAllowedSeries("FXJPYCAD"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries("FXCADUSD"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries("fxusdcad"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries("FXUSDCAD/../x"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries("FXUS1CAD"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries("V39079"));
    CHECK_FALSE(ExchangeRateService::isAllowedSeries(""));

    // Rejected before any request is made.
    ValetStub stub;
    REQUIRE(stub.server.ok());
    ExchangeRateService svc(stub.server.baseUrl());
    auto r = svc.getRate("FXUSD?CAD");
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::BadRequest);
    CHECK(stub.server.hits() == 0);
}

TEST_CASE("Exchange rate: parse sorts by date and finds the previous day", "[fx][unit]") {
    auto r = ExchangeRateService::parseObservations(kUsd, "FXUSDCAD");
    REQUIRE(r.isOk());
    const auto& j = r.value();
    CHECK(j["series"] == "FXUSDCAD");
    CHECK(j["base"] == "USD");
    CHECK(j["quote"] == "CAD");
    CHECK(j["rate"].get<double>() == Catch::Approx(1.3950));
    CHECK(j["date"] == "2026-12-04");
    CHECK(j["previous_rate"].get<double>() == Catch::Approx(1.3975));
    CHECK(j["previous_date"] == "2026-12-03");
    CHECK(j["change"].get<double>() == Catch::Approx(-0.0025));
    CHECK(j["source"] == "Bank of Canada");
    CHECK(j["stale"] == false);

    SECTION("one observation has no previous day") {
        auto one = ExchangeRateService::parseObservations(
            R"({"observations":[{"d":"2026-12-04","FXEURCAD":{"v":1.61}}]})", "FXEURCAD");
        REQUIRE(one.isOk());
        CHECK(one.value()["base"] == "EUR");
        CHECK(one.value()["rate"].get<double>() == Catch::Approx(1.61));
        CHECK(one.value()["previous_rate"].is_null());
        CHECK(one.value()["previous_date"].is_null());
        CHECK(one.value()["change"].is_null());
    }

    SECTION("surprises are a bad gateway") {
        for (const char* body : {"not json", "[]", R"({"observations":{}})",
                                 R"({"observations":[]})",
                                 R"({"observations":[{"d":"2026-12-04","FXUSDCAD":{"v":"abc"}}]})",
                                 R"({"observations":[{"d":"Dec 4","FXUSDCAD":{"v":"1.39"}}]})",
                                 R"({"observations":[{"d":"2026-12-04","FXUSDCAD":{"v":"-1"}}]})",
                                 R"({"observations":[{"d":"2026-12-04","FXEURCAD":{"v":"1.6"}}]})"}) {
            auto bad = ExchangeRateService::parseObservations(body, "FXUSDCAD");
            REQUIRE(bad.isErr());
            CHECK(bad.error().code == ErrorCode::BadGateway);
        }
    }
}

TEST_CASE("Exchange rate: fetches the series, caches it, and serves stale on failure",
          "[fx][unit]") {
    ValetStub stub;
    REQUIRE(stub.server.ok());
    FakeClock clock;
    ExchangeRateService svc(stub.server.baseUrl() + "/valet/", 6 * 3600, clock.fn());

    auto first = svc.getRate("FXUSDCAD");
    REQUIRE(first.isOk());
    CHECK(first.value()["rate"].get<double>() == Catch::Approx(1.3950));
    CHECK(first.value()["stale"] == false);
    REQUIRE(stub.server.requestLines().size() == 1);
    CHECK(stub.server.requestLines()[0] ==
          "GET /valet/observations/FXUSDCAD/json?recent=5 HTTP/1.1");

    // Within 6 h: from the cache, no second request.
    clock.seconds = 6 * 3600 - 1;
    REQUIRE(svc.getRate("FXUSDCAD").isOk());
    CHECK(stub.server.hits() == 1);

    // Expired and the Bank is down: the cached value, marked stale.
    clock.seconds = 6 * 3600 + 1;
    stub.status = 500;
    auto stale = svc.getRate("FXUSDCAD");
    REQUIRE(stale.isOk());
    CHECK(stale.value()["stale"] == true);
    CHECK(stale.value()["rate"].get<double>() == Catch::Approx(1.3950));
    CHECK(stub.server.hits() == 2);

    // A garbled reply is a failure too; inside the retry window no new request.
    stub.status = 200;
    stub.body = "<html>maintenance</html>";
    REQUIRE(svc.getRate("FXUSDCAD").value()["stale"] == true);
    CHECK(stub.server.hits() == 2);
    clock.seconds += ExchangeRateService::kFailureRetrySeconds + 1;
    REQUIRE(svc.getRate("FXUSDCAD").value()["stale"] == true);
    CHECK(stub.server.hits() == 3);

    // Back up: fresh again.
    clock.seconds += ExchangeRateService::kFailureRetrySeconds + 1;
    stub.body = kUsd;
    auto fresh = svc.getRate("FXUSDCAD");
    REQUIRE(fresh.isOk());
    CHECK(fresh.value()["stale"] == false);

    SECTION("nothing cached: failure is a bad gateway, unknown series not found") {
        stub.status = 503;
        auto r = svc.getRate("FXGBPCAD");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
        stub.status = 404;
        auto nf = svc.getRate("FXXYZCAD");
        REQUIRE(nf.isErr());
        CHECK(nf.error().code == ErrorCode::NotFound);
    }
}

// ─── Batch read (F-26, D-47) ──────────────────────────────────

namespace {

// Valet reply for any series, one day only.
std::string valetBody(const std::string& series, const char* rate) {
    return std::string(R"({"observations":[{"d":"2026-12-03",")") + series +
           R"(":{"v":"1.0000"}},{"d":"2026-12-04",")" + series + R"(":{"v":")" + rate + R"("}}]})";
}

// "/valet/observations/FXUSDCAD/json?recent=5" -> "FXUSDCAD"
std::string seriesOf(const std::string& target) {
    const std::string marker = "/observations/";
    auto at = target.find(marker);
    if (at == std::string::npos) return {};
    return target.substr(at + marker.size(), 8);
}

// The stub runs on its own thread and may move the clock (a slow Bank).
struct AtomicClock {
    std::atomic<int64_t> seconds{0};
    ExchangeRateService::Clock fn() {
        return [this] {
            return std::chrono::steady_clock::time_point(std::chrono::seconds(seconds.load()));
        };
    }
};

} // namespace

TEST_CASE("AC-113 Exchange rate batch: series list is validated, de-duplicated, capped at 24",
          "[fx][unit]") {
    auto ok = ExchangeRateService::parseSeriesList(" FXUSDCAD,FXEURCAD,,FXUSDCAD , FXGBPCAD");
    REQUIRE(ok.isOk());
    CHECK(ok.value() == std::vector<std::string>{"FXUSDCAD", "FXEURCAD", "FXGBPCAD"});

    for (const char* bad : {"", " , ,", "FXUSDCAD,FXCADUSD", "FXUSDCAD,fxeurcad",
                            "FXUSDCAD,FXUS1CAD", "FXUSDCAD,FXUSDCAD/../x"}) {
        auto r = ExchangeRateService::parseSeriesList(bad);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadRequest);
    }

    // The 24 Bank of Canada daily currencies are accepted; a 25th is not.
    std::string all;
    for (const char* c : {"AUD", "BRL", "CNY", "EUR", "HKD", "INR", "IDR", "JPY", "MYR", "MXN",
                          "NZD", "NOK", "PEN", "PLN", "SGD", "ZAR", "KRW", "SEK", "CHF", "TWD",
                          "THB", "TRY", "GBP", "USD"}) {
        all += std::string(all.empty() ? "" : ",") + "FX" + c + "CAD";
    }
    auto max = ExchangeRateService::parseSeriesList(all);
    REQUIRE(max.isOk());
    CHECK(max.value().size() == ExchangeRateService::kMaxBatchSeries);
    // Duplicates do not count towards the cap.
    CHECK(ExchangeRateService::parseSeriesList(all + ",FXUSDCAD,FXAUDCAD").isOk());
    auto over = ExchangeRateService::parseSeriesList(all + ",FXXXXCAD");
    REQUIRE(over.isErr());
    CHECK(over.error().code == ErrorCode::BadRequest);
}

TEST_CASE("AC-111 AC-115 Exchange rate batch: one failing series does not fail the others",
          "[fx][unit]") {
    StubHttpServer stub([](const std::string& target) -> StubHttpServer::Reply {
        const std::string s = seriesOf(target);
        if (s == "FXGBPCAD") return {500, "down"};
        if (s == "FXXYZCAD") return {404, "{}"};
        return {200, valetBody(s, s == "FXUSDCAD" ? "1.3950" : "1.6100")};
    });
    REQUIRE(stub.ok());
    FakeClock clock;
    ExchangeRateService svc(stub.baseUrl() + "/valet", 6 * 3600, clock.fn());

    auto rates = svc.getRates({"FXUSDCAD", "FXGBPCAD", "FXEURCAD", "FXXYZCAD"});
    REQUIRE(rates.is_array());
    REQUIRE(rates.size() == 4);
    CHECK(rates[0]["series"] == "FXUSDCAD");
    CHECK(rates[0]["rate"].get<double>() == Catch::Approx(1.3950));
    CHECK(rates[0]["date"] == "2026-12-04");
    CHECK(rates[0]["change"].get<double>() == Catch::Approx(0.395));
    CHECK(rates[0]["source"] == "Bank of Canada");
    CHECK(rates[1]["series"] == "FXGBPCAD");
    CHECK(rates[1].contains("error"));
    CHECK_FALSE(rates[1].contains("rate"));
    CHECK(rates[2]["series"] == "FXEURCAD");
    CHECK(rates[2]["base"] == "EUR");
    CHECK(rates[3]["series"] == "FXXYZCAD");
    CHECK(rates[3].contains("error"));
    CHECK(stub.hits() == 4);

    // The per-series cache is shared with getRate: no new upstream call for
    // the cached ones, and the 6 hour rule is unchanged.
    clock.seconds = 6 * 3600 - 1;
    REQUIRE(svc.getRate("FXEURCAD").isOk());
    auto again = svc.getRates({"FXUSDCAD", "FXEURCAD"});
    CHECK(again[0]["stale"] == false);
    CHECK(again[1]["stale"] == false);
    CHECK(stub.hits() == 4);
}

TEST_CASE("AC-115 Exchange rate batch: a slow Bank cannot hold the loop past the budget",
          "[fx][unit]") {
    AtomicClock clock;
    // Every upstream call takes 3 s of (fake) time.
    StubHttpServer stub([&clock](const std::string& target) -> StubHttpServer::Reply {
        clock.seconds += 3;
        return {200, valetBody(seriesOf(target), "1.2000")};
    });
    REQUIRE(stub.ok());
    ExchangeRateService svc(stub.baseUrl(), 6 * 3600, clock.fn());

    // Warm one series, then let it expire.
    REQUIRE(svc.getRate("FXCHFCAD").isOk());
    clock.seconds = 7 * 3600;
    const int64_t before = stub.hits();

    auto rates = svc.getRates({"FXUSDCAD", "FXEURCAD", "FXGBPCAD", "FXCHFCAD", "FXJPYCAD"});
    REQUIRE(rates.size() == 5);
    // 6 s budget at 3 s per call: two upstream calls, then cache only.
    CHECK(stub.hits() - before == 2);
    CHECK(rates[0]["rate"].get<double>() == Catch::Approx(1.2));
    CHECK(rates[1]["rate"].get<double>() == Catch::Approx(1.2));
    CHECK(rates[2]["series"] == "FXGBPCAD");
    CHECK(rates[2]["error"] == "unavailable");
    // Expired but cached: served stale rather than dropped.
    CHECK(rates[3]["series"] == "FXCHFCAD");
    CHECK(rates[3]["stale"] == true);
    CHECK(rates[4]["error"] == "unavailable");
}
