#include "SpendLedger.h"

#include "../../db/Database.h"
#include "../../util/Logger.h"

#include <ctime>

namespace forge {

namespace {

// Spend comparisons allow for floating-point noise in sums of small costs.
constexpr double kEpsilon = 1e-9;

double positive(double v) { return v > 0 ? v : 0.0; }

} // namespace

SpendLedger::SpendLedger(Caps caps, MonthFn month)
    : caps_(caps), monthFn_(std::move(month)) {
    month_ = monthFn_();
}

std::string SpendLedger::localMonth() {
    std::time_t t = std::time(nullptr);
    std::tm tm{};
    localtime_r(&t, &tm);
    char buf[16];
    std::strftime(buf, sizeof(buf), "%Y-%m", &tm);
    return buf;
}

void SpendLedger::rollLocked() {
    auto now = monthFn_();
    if (now != month_) {
        month_ = now;
        totalUsd_ = 0.0;
        users_.clear();
        dirty_ = true;
    }
}

SpendLedger::Verdict SpendLedger::reserve(int userId, bool isAdmin, double estimateUsd,
                                          std::uint64_t& holdId) {
    const double est = positive(estimateUsd);
    std::lock_guard<std::mutex> lock(mutex_);
    rollLocked();
    // The total ceiling first, then the user's own budget.
    if (totalUsd_ + reservedUsd_ + est > caps_.totalUsd + kEpsilon) {
        return Verdict::TotalCapReached;
    }
    auto spent = users_.find(userId);
    auto held = reservedByUser_.find(userId);
    const double mine = (spent == users_.end() ? 0.0 : spent->second) +
                        (held == reservedByUser_.end() ? 0.0 : held->second);
    if (mine + est > capFor(isAdmin) + kEpsilon) return Verdict::UserCapReached;

    holdId = nextHold_++;
    holds_[holdId] = {userId, est};
    reservedByUser_[userId] += est;
    reservedUsd_ += est;
    return Verdict::Ok;
}

void SpendLedger::settle(std::uint64_t holdId, double actualUsd) {
    std::lock_guard<std::mutex> lock(mutex_);
    rollLocked();
    auto it = holds_.find(holdId);
    if (it == holds_.end()) return;
    const Hold hold = it->second;
    holds_.erase(it);
    reservedUsd_ = positive(reservedUsd_ - hold.amount);
    auto r = reservedByUser_.find(hold.userId);
    if (r != reservedByUser_.end()) {
        r->second -= hold.amount;
        if (r->second <= kEpsilon) reservedByUser_.erase(r);
    }
    if (holds_.empty()) reservedUsd_ = 0.0;  // no drift once nothing is in flight

    const double cost = positive(actualUsd);
    if (cost > 0) {
        users_[hold.userId] += cost;
        totalUsd_ += cost;
        dirty_ = true;
    }
}

void SpendLedger::record(int userId, double usd) {
    if (usd <= 0) return;
    std::lock_guard<std::mutex> lock(mutex_);
    rollLocked();
    users_[userId] += usd;
    totalUsd_ += usd;
    dirty_ = true;
}

SpendLedger::Snapshot SpendLedger::snapshot() {
    std::lock_guard<std::mutex> lock(mutex_);
    rollLocked();
    Snapshot s;
    s.month = month_;
    s.totalUsd = totalUsd_;
    s.users = users_;
    s.reservedUsd = reservedUsd_;
    s.caps = caps_;
    return s;
}

JsonValue SpendLedger::toJson() {
    std::lock_guard<std::mutex> lock(mutex_);
    rollLocked();
    JsonValue users = JsonValue::object();
    for (const auto& [id, usd] : users_) users[std::to_string(id)] = usd;
    return {{"month", month_}, {"total_usd", totalUsd_}, {"users", std::move(users)}};
}

void SpendLedger::fromJson(const JsonValue& j, int legacyAdminId) {
    if (!j.is_object() || !j.contains("month") || !j["month"].is_string()) return;

    double total = 0.0;
    std::map<int, double> users;
    if (j.contains("users") && j["users"].is_object()) {
        for (auto it = j["users"].begin(); it != j["users"].end(); ++it) {
            if (!it.value().is_number()) return;
            int id = 0;
            try {
                std::size_t used = 0;
                id = std::stoi(it.key(), &used);
                if (used != it.key().size()) return;
            } catch (const std::exception&) {
                return;
            }
            users[id] = positive(it.value().get<double>());
        }
        if (j.contains("total_usd")) {
            if (!j["total_usd"].is_number()) return;
            total = positive(j["total_usd"].get<double>());
        } else {
            for (const auto& [_, usd] : users) total += usd;
        }
    } else if (j.contains("spent_usd") && j["spent_usd"].is_number()) {
        // PR 47 shape: one month total, all of it the admin's (only the admin used Claude).
        total = positive(j["spent_usd"].get<double>());
        if (legacyAdminId > 0 && total > 0) users[legacyAdminId] = total;
    } else {
        return;
    }

    std::lock_guard<std::mutex> lock(mutex_);
    month_ = j["month"].get<std::string>();
    totalUsd_ = total;
    users_ = std::move(users);
    dirty_ = false;
    rollLocked();  // a total saved in an earlier month starts this month at 0
}

bool SpendLedger::takeDirty() {
    std::lock_guard<std::mutex> lock(mutex_);
    bool d = dirty_;
    dirty_ = false;
    return d;
}

void SpendLedger::load(Database& db) {
    auto row = db.queryOne("SELECT value FROM runtime_config WHERE key = $1", {kRuntimeKey});
    if (!row) return;
    try {
        auto j = Json::parse(row->get("value"));
        int legacyAdmin = 0;
        if (j.is_object() && !j.contains("users")) {
            auto admin = db.queryOne(
                "SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1", {});
            if (admin) legacyAdmin = admin->getInt("id");
        }
        fromJson(j, legacyAdmin);
    } catch (const std::exception&) {
        Logger::warn("assistant", "Claude spend record unreadable; starting this month at 0", {});
    }
}

void SpendLedger::save(Database& db) {
    if (!takeDirty()) return;
    db.execute(
        "INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW()) "
        "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = NULL",
        {kRuntimeKey, Json::serialize(toJson())});
}

} // namespace forge
