#pragma once

#include "Json.h"

#include <string>

namespace forge {

// "Still fetching" answers (fix-list items 18, 26-28). A route whose data comes from an
// upstream (weather, rates, GitHub, RSS) reads only what the background worker has
// already fetched; while the worker is still at it, the route answers 202 with this body
// and the client asks again after retry_after_ms (the SDK does it for you).
//
// A service that has nothing to return yet returns pendingJson() as its value, so the
// result can travel through layers typed as JsonValue (the to-do backends); the
// controller turns isPending() values into 202.
inline constexpr int kPendingRetryMs = 1000;
inline constexpr const char* kPendingBody = R"({"pending":true,"retry_after_ms":1000})";

// {"pending": true, "retry_after_ms": 1000}, plus "state" when one is given (a short word
// the UI can show, e.g. "fetching").
inline JsonValue pendingJson(const std::string& state = "") {
    JsonValue j = JsonValue::object();
    j["pending"] = true;
    j["retry_after_ms"] = kPendingRetryMs;
    if (!state.empty()) j["state"] = state;
    return j;
}

inline bool isPending(const JsonValue& v) {
    if (!v.is_object()) return false;
    auto it = v.find("pending");
    return it != v.end() && it->is_boolean() && it->get<bool>();
}

} // namespace forge
