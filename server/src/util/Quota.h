#pragma once

#include <algorithm>
#include <cstdint>
#include <string>

namespace forge {

// Admins never count below this quota, whatever their row says (lane L4 lowered the
// default for everyone else to 2 GiB in migration 036).
inline constexpr int64_t kAdminQuotaFloorBytes = 53687091200;  // 50 GiB

// The quota that applies to a user: the row's value, raised to the admin floor for admins.
// Used by the upload check and by every user JSON, so what is shown is what is enforced (T4).
inline int64_t effectiveQuotaBytes(const std::string& role, int64_t rowQuotaBytes) {
    return role == "admin" ? std::max(rowQuotaBytes, kAdminQuotaFloorBytes) : rowQuotaBytes;
}

}  // namespace forge
