#include <catch2/catch_test_macros.hpp>

#include "db/Database.h"  // forge::Row
#include "db/SqlTime.h"

using forge::pgToIso;
using forge::pgToIsoJson;

TEST_CASE("pgToIso converts Postgres timestamptz to ISO-8601 UTC", "[sqltime]") {
    // Offset applied to reach UTC; microseconds truncated to milliseconds.
    REQUIRE(pgToIso("2026-05-12 20:06:00.734545-04") == "2026-05-13T00:06:00.734Z");
    REQUIRE(pgToIso("2026-05-12 20:06:00.734545+00") == "2026-05-12T20:06:00.734Z");
    REQUIRE(pgToIso("2026-05-12 20:06:00-04") == "2026-05-13T00:06:00.000Z");
    REQUIRE(pgToIso("2026-05-12 20:06:00.5+05:30") == "2026-05-12T14:36:00.500Z");
    // Offset crossing a day/year boundary.
    REQUIRE(pgToIso("2026-12-31 23:30:00-04") == "2027-01-01T03:30:00.000Z");
}

TEST_CASE("pgToIso is idempotent on its own output", "[sqltime]") {
    auto once = pgToIso("2026-05-12 20:06:00.734545-04");
    REQUIRE(pgToIso(once) == once);
}

TEST_CASE("pgToIso passes through empty and unparseable input", "[sqltime]") {
    REQUIRE(pgToIso("") == "");
    REQUIRE(pgToIso("not a date") == "not a date");
}

TEST_CASE("pgToIsoJson is null-safe for nullable columns", "[sqltime]") {
    forge::Row row;
    row.columns["created_at"] = "2026-05-12 20:06:00.734545-04";
    row.columns["edited_at"] = "";
    row.nullFields.insert("edited_at");

    REQUIRE(pgToIsoJson(row, "created_at") == forge::JsonValue("2026-05-13T00:06:00.734Z"));
    REQUIRE(pgToIsoJson(row, "edited_at").is_null());
}

TEST_CASE("isPgTimestamp accepts cursor timestamps and rejects malformed ones", "[sqltime]") {
    using forge::isPgTimestamp;
    // What Postgres emits for timestamptz, and the ISO forms clients may send.
    CHECK(isPgTimestamp("2026-05-12 20:06:00.734545-04"));
    CHECK(isPgTimestamp("2026-05-12 20:06:00.734545+00"));
    CHECK(isPgTimestamp("2026-05-12 20:06:00+05:30"));
    CHECK(isPgTimestamp("2026-05-12T20:06:00.734Z"));
    CHECK(isPgTimestamp("2026-05-12 20:06:00"));
    CHECK(isPgTimestamp("2026-05-12 20:06"));
    CHECK(isPgTimestamp("2026-01-01"));
    CHECK(isPgTimestamp("2024-02-29 00:00:00+00"));

    CHECK_FALSE(isPgTimestamp(""));
    CHECK_FALSE(isPgTimestamp("garbage"));
    CHECK_FALSE(isPgTimestamp("2026-13-01"));
    CHECK_FALSE(isPgTimestamp("2026-00-10"));
    CHECK_FALSE(isPgTimestamp("2026-02-30"));
    CHECK_FALSE(isPgTimestamp("2025-02-29"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 24:00:00"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:60:00"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:61"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:00."));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:00 00"));   // '+' decoded to a space
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:00+"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:00+5"));
    CHECK_FALSE(isPgTimestamp("2026-01-01 10:00:00+15:60"));
    CHECK_FALSE(isPgTimestamp("2026-01-01'; DROP TABLE files; --"));
    CHECK_FALSE(isPgTimestamp("2026-1-01"));
    CHECK_FALSE(isPgTimestamp("2026-01-01x"));
}

TEST_CASE("pgToEpochSeconds parses backup.sh (`date -Is`) and Postgres timestamps", "[sqltime]") {
    // 2026-12-05T08:00:01Z
    REQUIRE(forge::pgToEpochSeconds("2026-12-05T03:00:01-05:00") == 1796457601);
    REQUIRE(forge::pgToEpochSeconds("2026-12-05 08:00:01+00") == 1796457601);
    REQUIRE(forge::pgToEpochSeconds("2026-12-05T08:00:01.999Z") == 1796457601);
    REQUIRE_FALSE(forge::pgToEpochSeconds("").has_value());
    REQUIRE_FALSE(forge::pgToEpochSeconds("yesterday").has_value());
}
