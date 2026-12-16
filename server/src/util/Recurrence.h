#pragma once

#include "Result.h"

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace forge {

// Wall-clock civil datetime (no timezone). Total order by (y,m,d,H,M,S).
struct CivilDateTime {
    int year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
    bool operator<(const CivilDateTime& o) const;
    bool operator<=(const CivilDateTime& o) const;
    bool operator==(const CivilDateTime& o) const;
};

// Proleptic-Gregorian civil<->days helpers (Howard Hinnant; pure integer math).
int64_t daysFromCivil(int y, int m, int d);
void    civilFromDays(int64_t z, int& y, int& m, int& d);
int     weekdayFromCivil(int y, int m, int d);   // 0=Sun .. 6=Sat
int     daysInMonth(int y, int m);

// Parsed pragmatic-subset RRULE (DTSTART is NOT part of the string).
struct RRule {
    enum class Freq { Daily, Weekly, Monthly, Yearly };
    Freq freq = Freq::Daily;
    int  interval = 1;                    // >= 1
    int  count = 0;                       // 0 => unbounded by count
    std::optional<CivilDateTime> until;   // inclusive; compared in event-local civil time
    std::vector<int> byDay;               // weekday set 0..6; WEEKLY only in this subset
};

// Parse e.g. "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5". Unsupported parts
// (BYMONTHDAY/BYSETPOS/WKST/ordinal BYDAY/...) return an explicit error — never silently ignored.
Result<RRule> parseRRule(const std::string& rrule);

// Occurrences of `dtStart` under `rule` whose start falls in [windowStart, windowEnd)
// (half-open), at most maxInstances. COUNT/UNTIL are honored from dtStart regardless of window.
// Occurrences are returned in ascending order. Non-recurring events are handled by the caller.
std::vector<CivilDateTime> expandRRule(const CivilDateTime& dtStart, const RRule& rule,
                                       const CivilDateTime& windowStart,
                                       const CivilDateTime& windowEnd, int maxInstances);

} // namespace forge
