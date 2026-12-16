#pragma once

#include "../util/Json.h"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace forge {

class Row;

// Converts a raw Postgres timestamptz text value (as returned by row.get on a
// bare/SELECT * column, e.g. "2026-05-12 20:06:00.734545-04") into ISO-8601
// UTC with millisecond precision and a trailing Z ("2026-05-12T20:06:00.734Z").
//
// Apply this ONLY to DISPLAY timestamp fields in JSON responses. Never apply it
// to a pagination cursor / next_cursor value — millisecond truncation would
// move the boundary and cause duplicate/skipped rows. Cursors keep the raw
// full-precision Postgres value.
//
// Idempotent: re-applying to its own output yields the same string. Returns the
// input unchanged if it cannot be parsed, and "" for "" (preserves the prior
// null-as-"" behavior for non-null-typed reads).
std::string pgToIso(const std::string& pgTimestamp);

// Same input shapes as pgToIso (also ISO-8601 such as `date -Is` output,
// "2026-12-05T03:00:01-05:00"), as Unix epoch seconds; nullopt if unparseable.
std::optional<int64_t> pgToEpochSeconds(const std::string& pgTimestamp);

// True when `s` is a well-formed timestamp Postgres will cast to timestamptz:
// "YYYY-MM-DD[( |T)HH:MM[:SS[.fraction]]][Z|(+|-)HH[:MM]]" with in-range
// fields (real calendar dates). Use it to reject a malformed pagination cursor
// with 400 before the query, so a query failure can be treated as a 500.
bool isPgTimestamp(std::string_view s);

// Null-safe wrapper for nullable timestamp columns: returns JSON null when the
// column is SQL NULL, otherwise the ISO-8601 string from pgToIso.
JsonValue pgToIsoJson(const Row& row, std::string_view name);

} // namespace forge
