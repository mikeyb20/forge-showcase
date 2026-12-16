#include <catch2/catch_test_macros.hpp>
#include <catch2/catch_approx.hpp>

#include <string>

#include "services/WeatherService.h"
#include "util/StringUtil.h"

#include "http_test_helpers.h"

// WeatherService against a local stub standing in for Open-Meteo: these tests
// never reach api.open-meteo.com or geocoding-api.open-meteo.com.

using forge::ErrorCode;
using forge::WeatherService;
using forge::test::StubHttpServer;

namespace {

const char* kGeoToronto = R"({"results":[
  {"name":"Toronto","latitude":43.70011,"longitude":-79.4163,"country":"Canada","admin1":"Ontario","timezone":"America/Toronto"},
  {"name":"Toronto","latitude":40.46423,"longitude":-80.60091,"country":"United States","admin1":"Ohio","timezone":"America/New_York"}
]})";

// Night, partly cloudy now; five days covering clear, rain, snow, storm, and
// an unmapped code.
const char* kForecast = R"({
  "latitude":43.7,"longitude":-79.42,
  "current":{"time":"2026-12-05T21:00","temperature_2m":-3.4,"relative_humidity_2m":81,
             "apparent_temperature":-8.1,"weather_code":2,"is_day":0},
  "daily":{"time":["2026-12-05","2026-12-06","2026-12-07","2026-12-08","2026-12-09"],
           "weather_code":[0,63,73,95,42],
           "temperature_2m_max":[1.0,2.5,-1.0,4.2,3.3],
           "temperature_2m_min":[-5.0,-1.5,-7.25,0.5,-2.0]}
})";

bool startsWith(const std::string& s, const std::string& prefix) {
    return s.rfind(prefix, 0) == 0;
}

struct OpenMeteoStub {
    std::string geoBody = kGeoToronto;
    int geoStatus = 200;
    int forecastStatus = 200;
    StubHttpServer server{[this](const std::string& target) -> StubHttpServer::Reply {
        if (startsWith(target, "/v1/search")) return {geoStatus, geoBody};
        if (startsWith(target, "/v1/forecast")) return {forecastStatus, forecastStatus == 200 ? kForecast : "{}"};
        return {404, "{}"};
    }};

    WeatherService makeService() const {
        return WeatherService(1800, server.baseUrl() + "/v1/forecast", server.baseUrl() + "/v1/search");
    }
    std::string lineStarting(const std::string& prefix) const {
        for (const auto& l : server.requestLines()) {
            if (startsWith(l, prefix)) return l;
        }
        return "";
    }
};

} // namespace

TEST_CASE("StringUtil::urlEncode percent-encodes everything but unreserved", "[weather][unit]") {
    CHECK(forge::StringUtil::urlEncode("Toronto") == "Toronto");
    CHECK(forge::StringUtil::urlEncode("New York") == "New%20York");
    CHECK(forge::StringUtil::urlEncode("a&b=c/d?e#f,g") == "a%26b%3Dc%2Fd%3Fe%23f%2Cg");
    CHECK(forge::StringUtil::urlEncode("Zürich") == "Z%C3%BCrich");
    CHECK(forge::StringUtil::urlEncode("-._~") == "-._~");
}

TEST_CASE("WeatherService maps WMO codes to widget conditions and icons", "[weather][unit]") {
    auto check = [](int code, const char* text, const char* icon) {
        auto c = WeatherService::mapWeatherCode(code);
        CHECK(std::string(c.text) == text);
        CHECK(std::string(c.icon) == icon);
    };
    check(0, "Clear", "01");
    check(1, "Mainly clear", "02");
    check(2, "Partly cloudy", "03");
    check(3, "Overcast", "04");
    check(48, "Fog", "50");
    check(55, "Drizzle", "09");
    check(57, "Freezing drizzle", "09");
    check(61, "Rain", "10");
    check(67, "Freezing rain", "10");
    check(75, "Snow", "13");
    check(77, "Snow grains", "13");
    check(81, "Rain showers", "09");
    check(86, "Snow showers", "13");
    check(95, "Thunderstorm", "11");
    check(99, "Thunderstorm with hail", "11");
    check(42, "Unknown", "03");
    check(-1, "Unknown", "03");
}

TEST_CASE("WeatherService geocodes then builds the widget's response shape", "[weather][unit]") {
    OpenMeteoStub stub;
    REQUIRE(stub.server.ok());
    auto svc = stub.makeService();

    SECTION("metric") {
        auto r = svc.getWeather("Toronto");
        REQUIRE(r.isOk());
        const auto& j = r.value();
        CHECK(j["cached"].get<bool>() == false);

        const auto& cur = j["current"];
        CHECK(cur["temp"].get<double>() == Catch::Approx(-3.4));
        CHECK(cur["feels_like"].get<double>() == Catch::Approx(-8.1));
        CHECK(cur["humidity"].get<int>() == 81);
        CHECK(cur["conditions"].get<std::string>() == "Partly cloudy");
        CHECK(cur["icon"].get<std::string>() == "03n");  // is_day = 0
        CHECK(cur["location"].get<std::string>() == "Toronto, Ontario");

        const auto& fc = j["forecast"];
        REQUIRE(fc.size() == 5);
        CHECK(fc[0]["date"].get<std::string>() == "2026-12-05");
        CHECK(fc[0]["conditions"].get<std::string>() == "Clear");
        CHECK(fc[0]["icon"].get<std::string>() == "01d");
        CHECK(fc[0]["temp_max"].get<double>() == Catch::Approx(1.0));
        CHECK(fc[0]["temp_min"].get<double>() == Catch::Approx(-5.0));
        CHECK(fc[1]["conditions"].get<std::string>() == "Rain");
        CHECK(fc[1]["icon"].get<std::string>() == "10d");
        CHECK(fc[2]["icon"].get<std::string>() == "13d");
        CHECK(fc[2]["temp_min"].get<double>() == Catch::Approx(-7.25));
        CHECK(fc[3]["conditions"].get<std::string>() == "Thunderstorm");
        CHECK(fc[3]["icon"].get<std::string>() == "11d");
        CHECK(fc[4]["conditions"].get<std::string>() == "Unknown");

        auto geoLine = stub.lineStarting("GET /v1/search?");
        CHECK(geoLine.find("name=Toronto&") != std::string::npos);
        CHECK(geoLine.find("count=5") != std::string::npos);
        CHECK(geoLine.find("format=json") != std::string::npos);
        CHECK(geoLine.find("countryCode") == std::string::npos);

        auto fcLine = stub.lineStarting("GET /v1/forecast?");
        CHECK(fcLine.find("latitude=43.70011") != std::string::npos);
        CHECK(fcLine.find("longitude=-79.4163") != std::string::npos);
        CHECK(fcLine.find("current=temperature_2m%2Crelative_humidity_2m%2Capparent_temperature%2Cweather_code%2Cis_day")
              != std::string::npos);
        CHECK(fcLine.find("daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min") != std::string::npos);
        CHECK(fcLine.find("timezone=auto") != std::string::npos);
        CHECK(fcLine.find("forecast_days=5") != std::string::npos);
        CHECK(fcLine.find("temperature_unit") == std::string::npos);
    }

    SECTION("imperial asks for fahrenheit") {
        auto r = svc.getWeather("Toronto", "imperial");
        REQUIRE(r.isOk());
        CHECK(stub.lineStarting("GET /v1/forecast?").find("&temperature_unit=fahrenheit") != std::string::npos);
    }
}

TEST_CASE("WeatherService splits 'name, qualifier' and URL-encodes the name", "[weather][unit]") {
    OpenMeteoStub stub;
    REQUIRE(stub.server.ok());
    auto svc = stub.makeService();

    SECTION("2-letter qualifier is sent as countryCode") {
        auto r = svc.getWeather("Toronto, CA");
        REQUIRE(r.isOk());
        auto line = stub.lineStarting("GET /v1/search?");
        CHECK(line.find("name=Toronto&") != std::string::npos);
        CHECK(line.find("&countryCode=CA") != std::string::npos);
    }

    SECTION("lower-case country code is upper-cased") {
        REQUIRE(svc.getWeather("Toronto, ca").isOk());
        CHECK(stub.lineStarting("GET /v1/search?").find("&countryCode=CA") != std::string::npos);
    }

    SECTION("names with spaces and reserved characters are encoded") {
        REQUIRE(svc.getWeather("New York & Co, US").isOk());
        auto line = stub.lineStarting("GET /v1/search?");
        CHECK(line.find("name=New%20York%20%26%20Co&") != std::string::npos);
        CHECK(line.find("&countryCode=US") != std::string::npos);
    }

    SECTION("a longer qualifier picks among results by admin1 or country") {
        auto r = svc.getWeather("Toronto, ohio");
        REQUIRE(r.isOk());
        CHECK(r.value()["current"]["location"].get<std::string>() == "Toronto, Ohio");
        CHECK(stub.lineStarting("GET /v1/forecast?").find("latitude=40.46423") != std::string::npos);
        CHECK(stub.lineStarting("GET /v1/search?").find("countryCode") == std::string::npos);
    }

    SECTION("an unmatched qualifier falls back to the first result") {
        auto r = svc.getWeather("Toronto, Atlantis");
        REQUIRE(r.isOk());
        CHECK(r.value()["current"]["location"].get<std::string>() == "Toronto, Ontario");
    }
}

TEST_CASE("WeatherService: no geocoding match is NotFound", "[weather][unit]") {
    OpenMeteoStub stub;
    REQUIRE(stub.server.ok());
    auto svc = stub.makeService();

    for (const char* body : {R"({"generationtime_ms":0.5})", R"({"results":[]})"}) {
        stub.geoBody = body;
        auto r = svc.getWeather("Nowhereville");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::NotFound);
        CHECK(r.error().message == "Location not found");
    }
    CHECK(stub.lineStarting("GET /v1/forecast").empty());  // never asked for a forecast
}

TEST_CASE("WeatherService: upstream and network failures are BadGateway", "[weather][unit]") {
    OpenMeteoStub stub;
    REQUIRE(stub.server.ok());

    SECTION("geocoding returns 500") {
        stub.geoStatus = 500;
        auto r = stub.makeService().getWeather("Toronto");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
    SECTION("forecast returns 500") {
        stub.forecastStatus = 500;
        auto r = stub.makeService().getWeather("Toronto");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
    SECTION("geocoding body is not JSON") {
        stub.geoBody = "<html>oops</html>";
        auto r = stub.makeService().getWeather("Toronto");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
    SECTION("connection refused") {
        WeatherService svc(1800, "http://127.0.0.1:1/v1/forecast", "http://127.0.0.1:1/v1/search");
        auto r = svc.getWeather("Toronto");
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
}

TEST_CASE("WeatherService serves repeats from cache", "[weather][unit]") {
    OpenMeteoStub stub;
    REQUIRE(stub.server.ok());
    auto svc = stub.makeService();

    auto first = svc.getWeather("Toronto, CA");
    REQUIRE(first.isOk());
    CHECK(first.value()["cached"].get<bool>() == false);
    const int hitsAfterFirst = stub.server.hits();
    CHECK(hitsAfterFirst == 2);  // one geocode + one forecast

    auto second = svc.getWeather("Toronto, CA");
    REQUIRE(second.isOk());
    CHECK(second.value()["cached"].get<bool>() == true);
    CHECK(second.value()["current"] == first.value()["current"]);
    CHECK(stub.server.hits() == hitsAfterFirst);

    // Other units: a new forecast, but the geocode comes from its own cache.
    auto imperial = svc.getWeather("Toronto, CA", "imperial");
    REQUIRE(imperial.isOk());
    CHECK(imperial.value()["cached"].get<bool>() == false);
    CHECK(stub.server.hits() == hitsAfterFirst + 1);
}
