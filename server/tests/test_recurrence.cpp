#include <catch2/catch_test_macros.hpp>

#include "util/Recurrence.h"

#include <algorithm>

using namespace forge;

namespace {

CivilDateTime cdt(int y, int m, int d, int H = 0, int M = 0, int S = 0) {
    return CivilDateTime{y, m, d, H, M, S};
}

const CivilDateTime kWideStart = cdt(2000, 1, 1, 0, 0, 0);
const CivilDateTime kWideEnd = cdt(2100, 1, 1, 0, 0, 0);

std::vector<CivilDateTime> expandWide(const CivilDateTime& start, const RRule& rule,
                                      int maxInstances = 5000) {
    return expandRRule(start, rule, kWideStart, kWideEnd, maxInstances);
}

bool hasDate(const std::vector<CivilDateTime>& v, int y, int m, int d) {
    return std::any_of(v.begin(), v.end(), [&](const CivilDateTime& c) {
        return c.year == y && c.month == m && c.day == d;
    });
}

} // namespace

// ─── civil helpers ───────────────────────────────────────────

TEST_CASE("recurrence: civil<->days roundtrip", "[recurrence]") {
    REQUIRE(daysFromCivil(1970, 1, 1) == 0);
    for (const auto& c : {cdt(1900, 1, 1), cdt(2000, 2, 29), cdt(2026, 6, 2), cdt(2099, 12, 31)}) {
        int y, m, d;
        civilFromDays(daysFromCivil(c.year, c.month, c.day), y, m, d);
        CHECK(y == c.year);
        CHECK(m == c.month);
        CHECK(d == c.day);
    }
}

TEST_CASE("recurrence: weekday of known dates", "[recurrence]") {
    CHECK(weekdayFromCivil(1970, 1, 1) == 4); // Thursday
    CHECK(weekdayFromCivil(2026, 6, 2) == 2); // Tuesday
    CHECK(weekdayFromCivil(2026, 6, 1) == 1); // Monday
}

TEST_CASE("recurrence: daysInMonth and leap years", "[recurrence]") {
    CHECK(daysInMonth(2024, 2) == 29);
    CHECK(daysInMonth(2026, 2) == 28);
    CHECK(daysInMonth(2100, 2) == 28); // century non-leap
    CHECK(daysInMonth(2000, 2) == 29); // 400-divisible leap
    CHECK(daysInMonth(2026, 4) == 30);
    CHECK(daysInMonth(2026, 1) == 31);
}

// ─── parseRRule ──────────────────────────────────────────────

TEST_CASE("recurrence: parse all FREQ values", "[recurrence]") {
    CHECK(parseRRule("FREQ=DAILY").value().freq == RRule::Freq::Daily);
    CHECK(parseRRule("FREQ=WEEKLY").value().freq == RRule::Freq::Weekly);
    CHECK(parseRRule("FREQ=MONTHLY").value().freq == RRule::Freq::Monthly);
    CHECK(parseRRule("FREQ=YEARLY").value().freq == RRule::Freq::Yearly);
    CHECK(parseRRule("freq=daily").value().freq == RRule::Freq::Daily); // case-insensitive key+val
}

TEST_CASE("recurrence: parse interval and count with defaults", "[recurrence]") {
    auto r = parseRRule("FREQ=DAILY;INTERVAL=3;COUNT=5");
    REQUIRE(r.isOk());
    CHECK(r.value().interval == 3);
    CHECK(r.value().count == 5);

    auto d = parseRRule("FREQ=DAILY");
    CHECK(d.value().interval == 1);
    CHECK(d.value().count == 0);
}

TEST_CASE("recurrence: parse UNTIL date-only", "[recurrence]") {
    auto r = parseRRule("FREQ=DAILY;UNTIL=20261231");
    REQUIRE(r.isOk());
    REQUIRE(r.value().until.has_value());
    auto u = *r.value().until;
    CHECK((u.year == 2026 && u.month == 12 && u.day == 31));
    CHECK((u.hour == 23 && u.minute == 59 && u.second == 59));
}

TEST_CASE("recurrence: parse UNTIL datetime with Z", "[recurrence]") {
    auto r = parseRRule("FREQ=DAILY;UNTIL=20261231T180000Z");
    REQUIRE(r.isOk());
    auto u = *r.value().until;
    CHECK((u.year == 2026 && u.month == 12 && u.day == 31));
    CHECK((u.hour == 18 && u.minute == 0 && u.second == 0));
}

TEST_CASE("recurrence: parse BYDAY set", "[recurrence]") {
    auto r = parseRRule("FREQ=WEEKLY;BYDAY=MO,WE,FR");
    REQUIRE(r.isOk());
    std::vector<int> expected = {1, 3, 5};
    CHECK(r.value().byDay == expected);
}

TEST_CASE("recurrence: missing FREQ is an error", "[recurrence]") {
    CHECK(parseRRule("INTERVAL=2").isErr());
    CHECK(parseRRule("").isErr());
}

TEST_CASE("recurrence: unsupported parts are errors", "[recurrence]") {
    CHECK(parseRRule("FREQ=MONTHLY;BYMONTHDAY=1").isErr());
    CHECK(parseRRule("FREQ=WEEKLY;BYSETPOS=-1").isErr());
    CHECK(parseRRule("FREQ=WEEKLY;WKST=SU").isErr());
    CHECK(parseRRule("FREQ=DAILY;FOO=BAR").isErr());
    CHECK(parseRRule("FREQ=DAILY;malformed").isErr());
}

TEST_CASE("recurrence: ordinal BYDAY is an error", "[recurrence]") {
    CHECK(parseRRule("FREQ=WEEKLY;BYDAY=-1FR").isErr());
    CHECK(parseRRule("FREQ=WEEKLY;BYDAY=2MO").isErr());
}

TEST_CASE("recurrence: BYDAY with non-weekly FREQ is an error", "[recurrence]") {
    CHECK(parseRRule("FREQ=MONTHLY;BYDAY=MO").isErr());
    CHECK(parseRRule("FREQ=DAILY;BYDAY=MO").isErr());
}

TEST_CASE("recurrence: bad INTERVAL/COUNT are errors", "[recurrence]") {
    CHECK(parseRRule("FREQ=DAILY;INTERVAL=0").isErr());
    CHECK(parseRRule("FREQ=DAILY;INTERVAL=x").isErr());
    CHECK(parseRRule("FREQ=DAILY;COUNT=0").isErr());
    CHECK(parseRRule("FREQ=DAILY;UNTIL=2026").isErr());
}

// ─── expandRRule ─────────────────────────────────────────────

TEST_CASE("recurrence: daily basic", "[recurrence]") {
    auto rule = parseRRule("FREQ=DAILY;COUNT=5").value();
    auto occ = expandWide(cdt(2026, 6, 1, 9), rule);
    REQUIRE(occ.size() == 5);
    CHECK(occ.front() == cdt(2026, 6, 1, 9));
    CHECK(occ.back() == cdt(2026, 6, 5, 9));
}

TEST_CASE("recurrence: daily interval", "[recurrence]") {
    auto rule = parseRRule("FREQ=DAILY;INTERVAL=3;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 6, 1, 9), rule);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 6, 1, 9));
    CHECK(occ[1] == cdt(2026, 6, 4, 9));
    CHECK(occ[2] == cdt(2026, 6, 7, 9));
}

TEST_CASE("recurrence: weekly without BYDAY", "[recurrence]") {
    auto rule = parseRRule("FREQ=WEEKLY;INTERVAL=2;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 6, 2, 9), rule); // Tuesday
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 6, 2, 9));
    CHECK(occ[1] == cdt(2026, 6, 16, 9));
    CHECK(occ[2] == cdt(2026, 6, 30, 9));
}

TEST_CASE("recurrence: weekly BYDAY skips pre-DTSTART days", "[recurrence]") {
    // From a Tuesday with BYDAY=MO,WE,FR: the first week's Monday precedes DTSTART → skipped.
    auto rule = parseRRule("FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=4").value();
    auto occ = expandWide(cdt(2026, 6, 2, 9), rule); // Tue 2026-06-02
    REQUIRE(occ.size() == 4);
    CHECK(occ[0] == cdt(2026, 6, 3, 9));  // Wed
    CHECK(occ[1] == cdt(2026, 6, 5, 9));  // Fri
    CHECK(occ[2] == cdt(2026, 6, 8, 9));  // Mon (next week)
    CHECK(occ[3] == cdt(2026, 6, 10, 9)); // Wed
}

TEST_CASE("recurrence: weekly BYDAY with interval skips off weeks", "[recurrence]") {
    auto rule = parseRRule("FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=4").value();
    auto occ = expandWide(cdt(2026, 6, 2, 9), rule); // Tue 2026-06-02
    REQUIRE(occ.size() == 4);
    CHECK(occ[0] == cdt(2026, 6, 3, 9));  // Wed (week of 06-01)
    CHECK(occ[1] == cdt(2026, 6, 15, 9)); // Mon (week of 06-15, +2)
    CHECK(occ[2] == cdt(2026, 6, 17, 9)); // Wed
    CHECK(occ[3] == cdt(2026, 6, 29, 9)); // Mon (week of 06-29)
    // Off week (06-08/06-10) must be absent.
    CHECK_FALSE(hasDate(occ, 2026, 6, 8));
    CHECK_FALSE(hasDate(occ, 2026, 6, 10));
}

TEST_CASE("recurrence: monthly keeps day-of-month", "[recurrence]") {
    auto rule = parseRRule("FREQ=MONTHLY;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 1, 15, 8), rule);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 1, 15, 8));
    CHECK(occ[1] == cdt(2026, 2, 15, 8));
    CHECK(occ[2] == cdt(2026, 3, 15, 8));
}

TEST_CASE("recurrence: monthly skips short months", "[recurrence]") {
    // Day 31 monthly: Feb/Apr/Jun... are skipped entirely.
    auto rule = parseRRule("FREQ=MONTHLY;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 1, 31, 0), rule);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 1, 31));
    CHECK(occ[1] == cdt(2026, 3, 31)); // Feb skipped
    CHECK(occ[2] == cdt(2026, 5, 31)); // Apr skipped
    CHECK_FALSE(hasDate(occ, 2026, 2, 28));
}

TEST_CASE("recurrence: yearly basic", "[recurrence]") {
    auto rule = parseRRule("FREQ=YEARLY;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 7, 4, 12), rule);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 7, 4, 12));
    CHECK(occ[1] == cdt(2027, 7, 4, 12));
    CHECK(occ[2] == cdt(2028, 7, 4, 12));
}

TEST_CASE("recurrence: yearly Feb-29 only on leap years", "[recurrence]") {
    auto rule = parseRRule("FREQ=YEARLY;COUNT=3").value();
    auto occ = expandWide(cdt(2024, 2, 29, 9), rule);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2024, 2, 29, 9));
    CHECK(occ[1] == cdt(2028, 2, 29, 9));
    CHECK(occ[2] == cdt(2032, 2, 29, 9));
}

TEST_CASE("recurrence: COUNT caps even with a huge window", "[recurrence]") {
    auto rule = parseRRule("FREQ=DAILY;COUNT=7").value();
    auto occ = expandWide(cdt(2026, 1, 1, 0), rule, 5000);
    CHECK(occ.size() == 7);
}

TEST_CASE("recurrence: UNTIL is inclusive", "[recurrence]") {
    // Daily 09:00 with UNTIL exactly equal to an occurrence → that occurrence is included.
    auto rule = parseRRule("FREQ=DAILY;UNTIL=20260605T090000").value();
    auto occ = expandWide(cdt(2026, 6, 1, 9), rule);
    REQUIRE(occ.size() == 5);
    CHECK(occ.back() == cdt(2026, 6, 5, 9));

    // Date-only UNTIL → whole day inclusive.
    auto rule2 = parseRRule("FREQ=DAILY;UNTIL=20260605").value();
    auto occ2 = expandWide(cdt(2026, 6, 1, 9), rule2);
    CHECK(occ2.size() == 5);
}

TEST_CASE("recurrence: window filters but COUNT counts from DTSTART", "[recurrence]") {
    // 10 daily occurrences from 06-01; window only covers 06-04..06-06.
    auto rule = parseRRule("FREQ=DAILY;COUNT=10").value();
    auto occ = expandRRule(cdt(2026, 6, 1, 9), rule, cdt(2026, 6, 4, 0), cdt(2026, 6, 7, 0), 5000);
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 6, 4, 9));
    CHECK(occ[2] == cdt(2026, 6, 6, 9));
}

TEST_CASE("recurrence: window is half-open", "[recurrence]") {
    // Window [06-03 09:00, 06-05 09:00): start inclusive, end exclusive.
    auto rule = parseRRule("FREQ=DAILY").value();
    auto occ = expandRRule(cdt(2026, 6, 1, 9), rule, cdt(2026, 6, 3, 9), cdt(2026, 6, 5, 9), 5000);
    REQUIRE(occ.size() == 2);
    CHECK(occ[0] == cdt(2026, 6, 3, 9)); // == winStart, included
    CHECK(occ[1] == cdt(2026, 6, 4, 9));
    CHECK_FALSE(hasDate(occ, 2026, 6, 5)); // == winEnd, excluded
}

TEST_CASE("recurrence: maxInstances caps unbounded rule", "[recurrence]") {
    auto rule = parseRRule("FREQ=DAILY").value(); // unbounded
    auto occ = expandRRule(cdt(2026, 1, 1, 0), rule, kWideStart, kWideEnd, 10);
    CHECK(occ.size() == 10);
}

TEST_CASE("recurrence: empty when DTSTART after window", "[recurrence]") {
    auto rule = parseRRule("FREQ=DAILY").value();
    auto occ = expandRRule(cdt(2030, 1, 1, 0), rule, cdt(2000, 1, 1), cdt(2001, 1, 1), 5000);
    CHECK(occ.empty());
}

TEST_CASE("recurrence: civil sequence unchanged across DST week", "[recurrence]") {
    // Weekly Monday 09:00 spanning the US spring-forward (2026-03-08). In civil time the
    // local 09:00 is preserved every week; the UTC offset shift is proven in integration tests.
    auto rule = parseRRule("FREQ=WEEKLY;BYDAY=MO;COUNT=3").value();
    auto occ = expandWide(cdt(2026, 3, 2, 9), rule); // Mon 2026-03-02
    REQUIRE(occ.size() == 3);
    CHECK(occ[0] == cdt(2026, 3, 2, 9));
    CHECK(occ[1] == cdt(2026, 3, 9, 9)); // day after spring-forward, still 09:00 local
    CHECK(occ[2] == cdt(2026, 3, 16, 9));
    for (const auto& c : occ) CHECK(c.hour == 9);
}
