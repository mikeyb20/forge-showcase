#include "Recurrence.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <tuple>

namespace forge {

// ─── CivilDateTime ordering ──────────────────────────────────

namespace {

// Pack a CivilDateTime into a comparable tuple-ish int64 is risky (year range), so
// compare field-by-field.
int compareCivil(const CivilDateTime& a, const CivilDateTime& b) {
    auto key = [](const CivilDateTime& c) {
        return std::tie(c.year, c.month, c.day, c.hour, c.minute, c.second);
    };
    if (key(a) < key(b)) return -1;
    if (key(b) < key(a)) return 1;
    return 0;
}

} // namespace

bool CivilDateTime::operator<(const CivilDateTime& o) const { return compareCivil(*this, o) < 0; }
bool CivilDateTime::operator<=(const CivilDateTime& o) const { return compareCivil(*this, o) <= 0; }
bool CivilDateTime::operator==(const CivilDateTime& o) const { return compareCivil(*this, o) == 0; }

// ─── Civil <-> days (Howard Hinnant) ─────────────────────────

int64_t daysFromCivil(int y, int m, int d) {
    y -= (m <= 2);
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const int64_t yoe = static_cast<int64_t>(y) - era * 400;            // [0, 399]
    const int64_t doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1; // [0, 365]
    const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;           // [0, 146096]
    return era * 146097 + doe - 719468;
}

void civilFromDays(int64_t z, int& y, int& m, int& d) {
    z += 719468;
    const int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    const int64_t doe = z - era * 146097;                               // [0, 146096]
    const int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    const int64_t yr = yoe + era * 400;
    const int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);        // [0, 365]
    const int64_t mp = (5 * doy + 2) / 153;                            // [0, 11]
    d = static_cast<int>(doy - (153 * mp + 2) / 5 + 1);                 // [1, 31]
    m = static_cast<int>(mp < 10 ? mp + 3 : mp - 9);                    // [1, 12]
    y = static_cast<int>(yr + (m <= 2));
}

int weekdayFromCivil(int y, int m, int d) {
    const int64_t n = daysFromCivil(y, m, d);
    // 1970-01-01 (n=0) is Thursday = 4 in the 0=Sun..6=Sat scheme.
    return static_cast<int>(((n % 7) + 4 + 7) % 7);
}

int daysInMonth(int y, int m) {
    static const std::array<int, 12> kDays = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (m < 1 || m > 12) return 30;
    if (m == 2) {
        const bool leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
        return leap ? 29 : 28;
    }
    return kDays[static_cast<std::size_t>(m - 1)];
}

// ─── Civil arithmetic helpers ────────────────────────────────

namespace {

CivilDateTime withTimeOf(int y, int m, int d, const CivilDateTime& timeSrc) {
    return CivilDateTime{y, m, d, timeSrc.hour, timeSrc.minute, timeSrc.second};
}

CivilDateTime addDays(const CivilDateTime& c, int64_t k) {
    int y, m, d;
    civilFromDays(daysFromCivil(c.year, c.month, c.day) + k, y, m, d);
    return withTimeOf(y, m, d, c);
}

// Floor-divide / floor-mod for the month index math.
int64_t floorDiv(int64_t a, int64_t b) {
    int64_t q = a / b;
    if ((a % b != 0) && ((a < 0) != (b < 0))) --q;
    return q;
}
int64_t floorMod(int64_t a, int64_t b) { return a - floorDiv(a, b) * b; }

// base + k months, keeping day-of-month. nullopt when the target month is too short
// (e.g. Jan-31 + 1 month => Feb 31 does not exist).
std::optional<CivilDateTime> addMonthsKeepDom(const CivilDateTime& base, int64_t k) {
    const int64_t m0 = static_cast<int64_t>(base.month) - 1 + k;
    const int y = static_cast<int>(static_cast<int64_t>(base.year) + floorDiv(m0, 12));
    const int m = static_cast<int>(floorMod(m0, 12) + 1);
    if (base.day > daysInMonth(y, m)) return std::nullopt;
    return withTimeOf(y, m, base.day, base);
}

// First-of-month at midnight for the month `base` lands in after +k months.
CivilDateTime firstOfMonthAfter(const CivilDateTime& base, int64_t k) {
    const int64_t m0 = static_cast<int64_t>(base.month) - 1 + k;
    const int y = static_cast<int>(static_cast<int64_t>(base.year) + floorDiv(m0, 12));
    const int m = static_cast<int>(floorMod(m0, 12) + 1);
    return CivilDateTime{y, m, 1, 0, 0, 0};
}

// base + k years, keeping month/day. nullopt for Feb-29 landing on a non-leap year.
std::optional<CivilDateTime> addYearsKeepMd(const CivilDateTime& base, int64_t k) {
    const int y = static_cast<int>(static_cast<int64_t>(base.year) + k);
    if (base.month == 2 && base.day == 29 && daysInMonth(y, 2) != 29) return std::nullopt;
    return withTimeOf(y, base.month, base.day, base);
}

// Monday (civil date) of the ISO-week containing `c` (WKST=Monday, the subset default).
CivilDateTime mondayOf(const CivilDateTime& c) {
    const int wd = weekdayFromCivil(c.year, c.month, c.day); // 0=Sun..6=Sat
    const int deltaToMon = (wd + 6) % 7;                      // Mon->0, Sun->6
    return addDays(c, -deltaToMon);
}

std::string upperAscii(const std::string& s) {
    std::string out = s;
    for (auto& ch : out) ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
    return out;
}

std::vector<std::string> splitOn(const std::string& s, char delim) {
    std::vector<std::string> parts;
    std::string cur;
    for (char ch : s) {
        if (ch == delim) {
            parts.push_back(cur);
            cur.clear();
        } else {
            cur.push_back(ch);
        }
    }
    parts.push_back(cur);
    return parts;
}

// Strict non-negative integer parse; nullopt on empty / non-digit / overflow.
std::optional<int> parseIntStrict(const std::string& s) {
    if (s.empty()) return std::nullopt;
    long long v = 0;
    for (char ch : s) {
        if (ch < '0' || ch > '9') return std::nullopt;
        v = v * 10 + (ch - '0');
        if (v > 1000000000LL) return std::nullopt;
    }
    return static_cast<int>(v);
}

std::optional<int> parseTwo(const std::string& s, std::size_t pos) {
    if (pos + 1 >= s.size()) return std::nullopt;
    if (!std::isdigit(static_cast<unsigned char>(s[pos])) ||
        !std::isdigit(static_cast<unsigned char>(s[pos + 1]))) {
        return std::nullopt;
    }
    return (s[pos] - '0') * 10 + (s[pos + 1] - '0');
}

std::optional<int> parseFour(const std::string& s, std::size_t pos) {
    if (pos + 3 >= s.size()) return std::nullopt;
    int v = 0;
    for (std::size_t i = 0; i < 4; ++i) {
        char ch = s[pos + i];
        if (!std::isdigit(static_cast<unsigned char>(ch))) return std::nullopt;
        v = v * 10 + (ch - '0');
    }
    return v;
}

// Field-range validity for a civil datetime (month/day/time-of-day).
bool civilRangesOk(const CivilDateTime& c) {
    if (c.month < 1 || c.month > 12) return false;
    if (c.day < 1 || c.day > daysInMonth(c.year, c.month)) return false;
    if (c.hour > 23 || c.minute > 59 || c.second > 59) return false;
    return true;
}

// "YYYYMMDD" date-only UNTIL => 23:59:59 (inclusive whole day).
bool parseUntilDate(const std::string& v, CivilDateTime& out) {
    auto y = parseFour(v, 0);
    auto m = parseTwo(v, 4);
    auto d = parseTwo(v, 6);
    if (!y || !m || !d) return false;
    out = CivilDateTime{*y, *m, *d, 23, 59, 59};
    return true;
}

// "YYYYMMDDTHHMMSS" datetime UNTIL.
bool parseUntilDateTime(const std::string& v, CivilDateTime& out) {
    auto y = parseFour(v, 0);
    auto m = parseTwo(v, 4);
    auto d = parseTwo(v, 6);
    auto hh = parseTwo(v, 9);
    auto mm = parseTwo(v, 11);
    auto ss = parseTwo(v, 13);
    if (!y || !m || !d || !hh || !mm || !ss) return false;
    out = CivilDateTime{*y, *m, *d, *hh, *mm, *ss};
    return true;
}

// "YYYYMMDD" (=> 23:59:59 inclusive whole day) or "YYYYMMDDTHHMMSS" (trailing 'Z' optional).
// Documented simplification: compared as an event-local civil bound (keeps the expander DB-free).
std::optional<CivilDateTime> parseUntil(const std::string& valIn) {
    std::string val = valIn;
    if (!val.empty() && (val.back() == 'Z' || val.back() == 'z')) val.pop_back();

    CivilDateTime out;
    bool ok = false;
    if (val.size() == 8) {
        ok = parseUntilDate(val, out);
    } else if (val.size() == 15 && (val[8] == 'T' || val[8] == 't')) {
        ok = parseUntilDateTime(val, out);
    }
    if (!ok || !civilRangesOk(out)) return std::nullopt;
    return out;
}

std::optional<int> weekdayCode(const std::string& s) {
    static const std::array<std::pair<const char*, int>, 7> kMap = {{
        {"SU", 0}, {"MO", 1}, {"TU", 2}, {"WE", 3}, {"TH", 4}, {"FR", 5}, {"SA", 6},
    }};
    for (const auto& [name, code] : kMap) {
        if (s == name) return code;
    }
    return std::nullopt;
}

// Map a FREQ value to the enum; false on an unsupported frequency.
bool parseFreq(const std::string& val, RRule& rule) {
    std::string f = upperAscii(val);
    if (f == "DAILY") rule.freq = RRule::Freq::Daily;
    else if (f == "WEEKLY") rule.freq = RRule::Freq::Weekly;
    else if (f == "MONTHLY") rule.freq = RRule::Freq::Monthly;
    else if (f == "YEARLY") rule.freq = RRule::Freq::Yearly;
    else return false;
    return true;
}

// Parse a BYDAY value list into rule.byDay. Returns an error message on failure (ordinal
// BYDAY and unknown weekday tokens are rejected), or nullopt on success.
std::optional<std::string> parseByDayList(const std::string& val, RRule& rule) {
    for (const auto& part : splitOn(val, ',')) {
        if (part.empty()) return "invalid BYDAY: (empty)";
        char c0 = part.front();
        if (c0 == '+' || c0 == '-' || std::isdigit(static_cast<unsigned char>(c0))) {
            return "ordinal BYDAY unsupported: " + part;
        }
        auto wd = weekdayCode(upperAscii(part));
        if (!wd) return "invalid BYDAY: " + part;
        rule.byDay.push_back(*wd);
    }
    return std::nullopt;
}

// Parse a strictly-positive integer; nullopt on failure (non-numeric or < 1).
std::optional<int> parsePositiveInt(const std::string& val) {
    auto n = parseIntStrict(val);
    if (!n || *n < 1) return std::nullopt;
    return *n;
}

// Apply one parsed RRULE key/value pair to `rule`. Returns an error message on failure,
// or nullopt on success. Sets `freqSeen` when a FREQ part is consumed.
std::optional<std::string> applyRRulePart(const std::string& key, const std::string& val,
                                          RRule& rule, bool& freqSeen) {
    if (key == "FREQ") {
        if (!parseFreq(val, rule)) return "unsupported FREQ: " + val;
        freqSeen = true;
    } else if (key == "INTERVAL") {
        auto n = parsePositiveInt(val);
        if (!n) return "INTERVAL must be >= 1";
        rule.interval = *n;
    } else if (key == "COUNT") {
        auto n = parsePositiveInt(val);
        if (!n) return "COUNT must be >= 1";
        rule.count = *n;
    } else if (key == "UNTIL") {
        auto u = parseUntil(val);
        if (!u) return "invalid UNTIL: " + val;
        rule.until = *u;
    } else if (key == "BYDAY") {
        return parseByDayList(val, rule);
    } else {
        return "unsupported RRULE part: " + key;
    }
    return std::nullopt;
}

enum class Flow { Continue, Stop };

// Accumulates ascending occurrences honoring COUNT/UNTIL and the [winStart,winEnd) window,
// capped at maxInstances. `process` is called for each real occurrence in ascending order.
struct Emitter {
    std::vector<CivilDateTime>& out;
    const RRule& rule;
    const CivilDateTime& winStart;
    const CivilDateTime& winEnd;
    int maxInstances;
    int emitted = 0;

    Flow process(const CivilDateTime& c) {
        if (rule.count > 0 && emitted >= rule.count) return Flow::Stop;
        if (rule.until && *rule.until < c) return Flow::Stop;
        ++emitted;
        if (winStart <= c && c < winEnd) {
            out.push_back(c);
            if (static_cast<int>(out.size()) >= maxInstances) return Flow::Stop;
        }
        if (winEnd <= c) return Flow::Stop; // ascending => nothing later qualifies
        return Flow::Continue;
    }
};

void expandDaily(const CivilDateTime& dtStart, const RRule& rule, Emitter& em) {
    CivilDateTime c = dtStart;
    while (em.process(c) == Flow::Continue) c = addDays(c, rule.interval);
}

// Emit one week's BYDAY occurrences in Monday-relative ascending order.
Flow emitWeekByDay(const CivilDateTime& weekStart, const CivilDateTime& dtStart,
                   const RRule& rule, Emitter& em) {
    for (int offset = 0; offset < 7; ++offset) {
        int wd = (offset + 1) % 7; // 0->Mon(1) ... 6->Sun(0)
        if (std::find(rule.byDay.begin(), rule.byDay.end(), wd) == rule.byDay.end()) continue;
        CivilDateTime occDate = addDays(weekStart, offset);
        CivilDateTime c = withTimeOf(occDate.year, occDate.month, occDate.day, dtStart);
        if (c < dtStart) continue; // skip pre-DTSTART days in the first week
        if (em.process(c) == Flow::Stop) return Flow::Stop;
    }
    return Flow::Continue;
}

void expandWeeklyByDay(const CivilDateTime& dtStart, const RRule& rule, Emitter& em) {
    CivilDateTime weekStart = mondayOf(dtStart); // civil date (midnight time fields)
    while (true) {
        if (emitWeekByDay(weekStart, dtStart, rule, em) == Flow::Stop) break;
        weekStart = addDays(weekStart, 7LL * rule.interval);
        // Safety termination: once the whole week is at/after window end and UNTIL (if any)
        // is already past, no further candidate can qualify.
        if (em.winEnd <= weekStart && (!rule.until || *rule.until < weekStart)) break;
    }
}

void expandWeekly(const CivilDateTime& dtStart, const RRule& rule, Emitter& em) {
    if (rule.byDay.empty()) {
        CivilDateTime c = dtStart;
        while (em.process(c) == Flow::Continue) c = addDays(c, 7LL * rule.interval);
    } else {
        expandWeeklyByDay(dtStart, rule, em);
    }
}

void expandMonthly(const CivilDateTime& dtStart, const RRule& rule, Emitter& em) {
    int64_t n = 0;
    while (true) {
        auto cand = addMonthsKeepDom(dtStart, n * rule.interval);
        if (cand) {
            if (em.process(*cand) == Flow::Stop) break;
        } else {
            CivilDateTime nominal = firstOfMonthAfter(dtStart, n * rule.interval);
            if (em.winEnd <= nominal && (!rule.until || *rule.until < nominal)) break;
        }
        ++n;
    }
}

void expandYearly(const CivilDateTime& dtStart, const RRule& rule, Emitter& em) {
    int64_t n = 0;
    while (true) {
        auto cand = addYearsKeepMd(dtStart, n * rule.interval);
        if (cand) {
            if (em.process(*cand) == Flow::Stop) break;
        } else {
            CivilDateTime nominal{static_cast<int>(static_cast<int64_t>(dtStart.year) +
                                                   n * rule.interval),
                                  dtStart.month, 1, 0, 0, 0};
            if (em.winEnd <= nominal && (!rule.until || *rule.until < nominal)) break;
        }
        ++n;
    }
}

} // namespace

// ─── parseRRule ──────────────────────────────────────────────

Result<RRule> parseRRule(const std::string& rrule) {
    if (rrule.empty()) return Result<RRule>::err("empty RRULE");

    RRule rule;
    bool freqSeen = false;

    for (const auto& token : splitOn(rrule, ';')) {
        if (token.empty()) continue;
        auto eq = token.find('=');
        if (eq == std::string::npos) return Result<RRule>::err("malformed RRULE part: " + token);
        std::string key = upperAscii(token.substr(0, eq));
        std::string val = token.substr(eq + 1);
        if (auto err = applyRRulePart(key, val, rule, freqSeen)) {
            return Result<RRule>::err(*err);
        }
    }

    if (!freqSeen) return Result<RRule>::err("RRULE requires FREQ");
    if (!rule.byDay.empty() && rule.freq != RRule::Freq::Weekly) {
        return Result<RRule>::err("BYDAY supported only for WEEKLY in this subset");
    }
    std::sort(rule.byDay.begin(), rule.byDay.end());
    rule.byDay.erase(std::unique(rule.byDay.begin(), rule.byDay.end()), rule.byDay.end());
    return Result<RRule>::ok(std::move(rule));
}

// ─── expandRRule ─────────────────────────────────────────────

std::vector<CivilDateTime> expandRRule(const CivilDateTime& dtStart, const RRule& rule,
                                       const CivilDateTime& windowStart,
                                       const CivilDateTime& windowEnd, int maxInstances) {
    std::vector<CivilDateTime> out;
    if (maxInstances <= 0) return out;

    Emitter em{out, rule, windowStart, windowEnd, maxInstances};
    switch (rule.freq) {
        case RRule::Freq::Daily:   expandDaily(dtStart, rule, em);   break;
        case RRule::Freq::Weekly:  expandWeekly(dtStart, rule, em);  break;
        case RRule::Freq::Monthly: expandMonthly(dtStart, rule, em); break;
        case RRule::Freq::Yearly:  expandYearly(dtStart, rule, em);  break;
    }
    return out;
}

} // namespace forge
