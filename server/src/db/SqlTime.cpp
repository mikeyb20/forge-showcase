#include "SqlTime.h"

#include "Database.h"

#include <cstdio>
#include <ctime>

namespace forge {

namespace {

// Shared parser for pgToIso / pgToEpochSeconds. False when `ts` does not match.
bool parsePgTimestamp(const std::string& ts, std::time_t& epochOut, int& millisOut) {
    if (ts.empty()) return false;

    int year = 0, mon = 0, day = 0, hour = 0, min = 0, sec = 0;
    // The date/time separator is a space or 'T'.
    char sep = '\0';
    // Use sscanf for the fixed date+time prefix.
    if (std::sscanf(ts.c_str(), "%4d-%2d-%2d%c%2d:%2d:%2d",
                    &year, &mon, &day, &sep, &hour, &min, &sec) != 7) {
        return false;
    }
    if (sep != ' ' && sep != 'T') return false;

    // Locate the fractional seconds (optional) and timezone offset (optional).
    // Walk from the end: the offset, if present, is a trailing [+-]HH[:MM].
    int millis = 0;
    int offSign = 1, offH = 0, offM = 0;

    // Find where the seconds field ends (first index after "HH:MM:SS").
    // Date "YYYY-MM-DD" = 10 chars, sep = 1, "HH:MM:SS" = 8 -> index 19.
    size_t pos = 19;
    if (pos > ts.size()) return false;

    // Optional fractional part: ".ddd..."
    if (pos < ts.size() && ts[pos] == '.') {
        size_t fracStart = ++pos;
        std::string frac;
        while (pos < ts.size() && ts[pos] >= '0' && ts[pos] <= '9') {
            frac += ts[pos];
            ++pos;
        }
        if (pos == fracStart) return false; // a '.' with no digits is malformed
        // Take first 3 digits as milliseconds, zero-padding if shorter.
        frac.resize(3, '0');
        millis = (frac[0] - '0') * 100 + (frac[1] - '0') * 10 + (frac[2] - '0');
    }

    // Optional timezone offset.
    if (pos < ts.size() && (ts[pos] == '+' || ts[pos] == '-')) {
        offSign = (ts[pos] == '-') ? -1 : 1;
        ++pos;
        if (std::sscanf(ts.c_str() + pos, "%2d", &offH) != 1) return false;
        pos += 2;
        if (pos < ts.size() && ts[pos] == ':') ++pos;
        if (pos < ts.size() && ts[pos] >= '0' && ts[pos] <= '9') {
            std::sscanf(ts.c_str() + pos, "%2d", &offM);
        }
    }
    // 'Z' or no offset -> already UTC (offsets stay 0).

    std::tm tmUtc{};
    tmUtc.tm_year = year - 1900;
    tmUtc.tm_mon = mon - 1;
    tmUtc.tm_mday = day;
    tmUtc.tm_hour = hour;
    tmUtc.tm_min = min;
    tmUtc.tm_sec = sec;

    // Interpret the parsed wall-clock fields as UTC, then subtract the offset
    // to recover the true UTC instant. timegm avoids local-timezone effects.
    std::time_t epoch = timegm(&tmUtc);
    if (epoch == static_cast<std::time_t>(-1)) return false;
    epoch -= offSign * (offH * 3600 + offM * 60);

    epochOut = epoch;
    millisOut = millis;
    return true;
}

} // namespace

std::optional<int64_t> pgToEpochSeconds(const std::string& ts) {
    std::time_t epoch = 0;
    int millis = 0;
    if (!parsePgTimestamp(ts, epoch, millis)) return std::nullopt;
    return static_cast<int64_t>(epoch);
}

// Parses Postgres timestamptz text and re-emits ISO-8601 UTC with milliseconds.
// Accepted input shape: "YYYY-MM-DD HH:MM:SS[.ffffff][(+|-)HH[:MM]]" (Postgres
// may also emit "T" as the date/time separator). The offset is applied to
// produce true UTC, so the result is correct regardless of the DB session
// timezone. If parsing fails the original string is returned untouched.
std::string pgToIso(const std::string& ts) {
    std::time_t epoch = 0;
    int millis = 0;
    if (!parsePgTimestamp(ts, epoch, millis)) return ts;

    std::tm out{};
    gmtime_r(&epoch, &out);

    // Sized for the theoretical worst case of seven int fields so -O2's
    // -Wformat-truncation analysis is satisfied (real output is ~24 chars).
    char buf[96];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",
                  out.tm_year + 1900, out.tm_mon + 1, out.tm_mday,
                  out.tm_hour, out.tm_min, out.tm_sec, millis);
    return std::string(buf);
}

JsonValue pgToIsoJson(const Row& row, std::string_view name) {
    if (row.isNull(name)) return JsonValue(nullptr);
    return JsonValue(pgToIso(row.get(name)));
}

namespace {

// Reads exactly `n` digits at s[pos]; advances pos. False if any is not a digit.
bool readDigits(std::string_view s, size_t& pos, size_t n, int& out) {
    if (pos + n > s.size()) return false;
    int v = 0;
    for (size_t i = 0; i < n; ++i) {
        char c = s[pos + i];
        if (c < '0' || c > '9') return false;
        v = v * 10 + (c - '0');
    }
    pos += n;
    out = v;
    return true;
}

bool isLeapYear(int y) { return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0; }

} // namespace

bool isPgTimestamp(std::string_view s) {
    size_t pos = 0;
    int year = 0, mon = 0, day = 0;
    if (!readDigits(s, pos, 4, year) || pos >= s.size() || s[pos++] != '-' ||
        !readDigits(s, pos, 2, mon) || pos >= s.size() || s[pos++] != '-' ||
        !readDigits(s, pos, 2, day)) {
        return false;
    }
    static constexpr int kDays[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (year < 1 || mon < 1 || mon > 12 || day < 1) return false;
    const int maxDay = kDays[mon - 1] + (mon == 2 && isLeapYear(year) ? 1 : 0);
    if (day > maxDay) return false;
    if (pos == s.size()) return true;  // date only

    if (s[pos] != ' ' && s[pos] != 'T') return false;
    ++pos;
    int hour = 0, min = 0, sec = 0;
    if (!readDigits(s, pos, 2, hour) || pos >= s.size() || s[pos++] != ':' ||
        !readDigits(s, pos, 2, min) || hour > 23 || min > 59) {
        return false;
    }
    if (pos < s.size() && s[pos] == ':') {
        ++pos;
        if (!readDigits(s, pos, 2, sec) || sec > 59) return false;
        if (pos < s.size() && s[pos] == '.') {
            size_t start = ++pos;
            while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos;
            if (pos == start) return false;
        }
    }
    if (pos == s.size()) return true;  // no zone: session time zone

    if (s[pos] == 'Z') return pos + 1 == s.size();
    if (s[pos] != '+' && s[pos] != '-') return false;
    ++pos;
    int offH = 0, offM = 0;
    if (!readDigits(s, pos, 2, offH) || offH > 15) return false;
    if (pos < s.size() && s[pos] == ':') {
        ++pos;
        if (!readDigits(s, pos, 2, offM) || offM > 59) return false;
    }
    return pos == s.size();
}

} // namespace forge
