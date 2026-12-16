#include "TwoStepService.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"
#include "../util/Totp.h"

#include <sodium.h>

#include <cctype>
#include <chrono>
#include <stdexcept>

namespace forge {

namespace {

int64_t nowUnix() {
    return std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

bool isSixDigits(const std::string& code) {
    if (code.size() != static_cast<size_t>(Totp::kDigits)) return false;
    for (char c : code) {
        if (c < '0' || c > '9') return false;
    }
    return true;
}

std::string hexToBytes(const std::string& hex) {
    std::string out;
    out.reserve(hex.size() / 2);
    for (size_t i = 0; i + 1 < hex.size(); i += 2) {
        out += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
    }
    return out;
}

std::string toHex(const std::string& raw) {
    static const char* digits = "0123456789abcdef";
    std::string out;
    out.reserve(raw.size() * 2);
    for (char ch : raw) {
        auto c = static_cast<unsigned char>(ch);
        out += digits[c >> 4];
        out += digits[c & 15];
    }
    return out;
}

} // namespace

bool TwoStepService::isValidKey(const std::string& s) {
    if (s.size() != 64) return false;
    for (char c : s) {
        if (!std::isxdigit(static_cast<unsigned char>(c))) return false;
    }
    return true;
}

TwoStepService::TwoStepService(Database& db, const std::string& jwtSecret,
                               const std::string& totpKeyHex)
    : db_(db)
    // Derived, so the JWT signing key itself never encrypts anything.
    , legacyKey_(Crypto::hmacSha256("forge-two-step-secret-v1", jwtSecret))
    , legacyRecoveryKey_(Crypto::hmacSha256("forge-recovery-code-v1", jwtSecret)) {
    static_assert(crypto_secretbox_KEYBYTES == 32, "secretbox key is 32 bytes");
    if (!totpKeyHex.empty() && !isValidKey(totpKeyHex)) {
        throw std::invalid_argument("totp_key must be exactly 64 hex characters");
    }
    hasOwnKey_ = !totpKeyHex.empty();
    if (hasOwnKey_) {
        const std::string raw = hexToBytes(totpKeyHex);
        key_ = Crypto::hmacSha256("forge-two-step-secret-v2", raw);
        recoveryKey_ = Crypto::hmacSha256("forge-recovery-code-v1", raw);
    } else {
        key_ = legacyKey_;
        recoveryKey_ = legacyRecoveryKey_;
    }
}

// ─── Secret at rest ──────────────────────────────────────────

std::string TwoStepService::encryptSecret(const std::string& secret) const {
    std::string nonce = Crypto::randomBytes(crypto_secretbox_NONCEBYTES);
    std::string box(secret.size() + crypto_secretbox_MACBYTES, '\0');
    crypto_secretbox_easy(reinterpret_cast<unsigned char*>(box.data()),
                          reinterpret_cast<const unsigned char*>(secret.data()), secret.size(),
                          reinterpret_cast<const unsigned char*>(nonce.data()),
                          reinterpret_cast<const unsigned char*>(key_.data()));
    return Crypto::base64urlEncode(nonce + box);
}

std::optional<std::string> TwoStepService::decryptSecret(const std::string& stored) const {
    // S-06: the totp_key box first, then (until reencryptSecrets has moved the row)
    // the old jwt_secret one.
    if (auto plain = openBox(stored, key_)) return plain;
    if (hasOwnKey_) return openBox(stored, legacyKey_);
    return std::nullopt;
}

std::optional<std::string> TwoStepService::openBox(const std::string& stored,
                                                   const std::string& key) {
    std::string raw = Crypto::base64urlDecode(stored);
    if (raw.size() <= crypto_secretbox_NONCEBYTES + crypto_secretbox_MACBYTES) return std::nullopt;
    const std::string nonce = raw.substr(0, crypto_secretbox_NONCEBYTES);
    const std::string box = raw.substr(crypto_secretbox_NONCEBYTES);
    std::string plain(box.size() - crypto_secretbox_MACBYTES, '\0');
    if (crypto_secretbox_open_easy(reinterpret_cast<unsigned char*>(plain.data()),
                                   reinterpret_cast<const unsigned char*>(box.data()), box.size(),
                                   reinterpret_cast<const unsigned char*>(nonce.data()),
                                   reinterpret_cast<const unsigned char*>(key.data())) != 0) {
        return std::nullopt;
    }
    return plain;
}

TwoStepService::Rekey TwoStepService::reencryptSecrets(std::optional<int> onlyUser) {
    Rekey r;
    if (!hasOwnKey_) return r;
    auto rows = onlyUser
        ? db_.query("SELECT id, totp_secret_enc FROM users "
                    "WHERE totp_secret_enc IS NOT NULL AND id = $1",
                    {std::to_string(*onlyUser)})
        : db_.query("SELECT id, totp_secret_enc FROM users WHERE totp_secret_enc IS NOT NULL", {});
    for (const auto& row : rows) {
        const std::string stored = row.get("totp_secret_enc");
        if (openBox(stored, key_)) {
            ++r.current;
            continue;
        }
        auto plain = openBox(stored, legacyKey_);
        if (!plain) {
            ++r.unreadable;
            Logger::error("auth", "Two-step secret opens with neither key; user needs a reset",
                          {{"user_id", row.getInt("id")}});
            continue;
        }
        // Only replaces the value we read, so a setup racing this run is never undone.
        r.moved += db_.execute(
            "UPDATE users SET totp_secret_enc = $2 WHERE id = $1 AND totp_secret_enc = $3",
            {row.get("id"), encryptSecret(*plain), stored});
    }
    if (!onlyUser || r.moved > 0 || r.unreadable > 0) {
        Logger::info("auth", "Two-step secrets on totp_key",
                     {{"moved", r.moved}, {"already", r.current}, {"unreadable", r.unreadable}});
    }
    return r;
}

std::optional<std::string> TwoStepService::loadSecret(const Row& row) const {
    if (row.isNull("totp_secret_enc")) return std::nullopt;
    auto secret = decryptSecret(row.get("totp_secret_enc"));
    if (!secret) {
        Logger::error("auth", "Two-step secret could not be decrypted (totp_key or jwt_secret changed?)",
                      {{"user_id", row.getInt("id")}});
    }
    return secret;
}

// ─── Recovery codes ──────────────────────────────────────────

std::string TwoStepService::normalizeRecoveryCode(const std::string& code) {
    std::string out;
    for (char c : code) {
        if (c == '-' || c == ' ') continue;
        out += static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    }
    return out;
}

std::vector<std::string> TwoStepService::makeRecoveryCodes(int userId) {
    std::vector<std::string> codes;
    std::vector<std::string> hashes;
    for (int i = 0; i < kRecoveryCodeCount; ++i) {
        std::string raw = Totp::base32Encode(Crypto::randomBytes(7)).substr(0, 10);
        codes.push_back(raw.substr(0, 5) + "-" + raw.substr(5));
        hashes.push_back(recoveryHashCandidates(raw).front());
    }
    db_.execute("DELETE FROM user_recovery_codes WHERE user_id = $1", {std::to_string(userId)});
    for (const auto& h : hashes) {
        db_.execute("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2)",
                    {std::to_string(userId), h});
    }
    return codes;
}

std::vector<std::string> TwoStepService::recoveryHashCandidates(const std::string& normalized) const {
    // S-11: HMAC under a server key, so a database copy alone can't be checked
    // offline against guesses. Codes made before it are plain SHA-256.
    std::vector<std::string> out{toHex(Crypto::hmacSha256(normalized, recoveryKey_))};
    // Made while totp_key was not set yet (deploy before the forge.env step).
    if (hasOwnKey_) out.push_back(toHex(Crypto::hmacSha256(normalized, legacyRecoveryKey_)));
    out.push_back(Crypto::sha256Hex(normalized));
    return out;
}

// ─── Public API ──────────────────────────────────────────────

SvcResult<TwoStepService::Status> TwoStepService::status(int userId) {
    auto row = db_.queryOne(
        "SELECT totp_secret_enc IS NOT NULL AS has_secret, totp_enabled_at IS NOT NULL AS enabled, "
        "(SELECT COUNT(*) FROM user_recovery_codes r WHERE r.user_id = u.id AND r.used_at IS NULL) "
        "AS codes_left FROM users u WHERE u.id = $1",
        {std::to_string(userId)});
    if (!row) return SvcResult<Status>::err(ServiceError::notFound("User not found"));
    Status s;
    s.enabled = row->getBool("enabled");
    s.setupPending = !s.enabled && row->getBool("has_secret");
    s.recoveryCodesLeft = s.enabled ? row->getInt("codes_left") : 0;
    return SvcResult<Status>::ok(s);
}

bool TwoStepService::isEnabled(int userId) {
    auto row = db_.queryOne("SELECT totp_enabled_at IS NOT NULL AS enabled FROM users WHERE id = $1",
                            {std::to_string(userId)});
    return row && row->getBool("enabled");
}

SvcResult<TwoStepService::Setup> TwoStepService::beginSetup(int userId,
                                                            const std::string& accountLabel) {
    if (isEnabled(userId)) {
        return SvcResult<Setup>::err(ServiceError::conflict("Two-step login is already on"));
    }
    std::string secret = Crypto::randomBytes(Totp::kSecretBytes);
    int n = db_.execute(
        "UPDATE users SET totp_secret_enc = $2, totp_last_step = 0 "
        "WHERE id = $1 AND totp_enabled_at IS NULL",
        {std::to_string(userId), encryptSecret(secret)});
    if (n != 1) return SvcResult<Setup>::err(ServiceError::notFound("User not found"));
    Setup s;
    s.secret = Totp::base32Encode(secret);
    s.otpauthUri = Totp::otpauthUri(kIssuer, accountLabel, s.secret);
    Logger::info("auth", "Two-step setup started", {{"user_id", userId}});
    return SvcResult<Setup>::ok(std::move(s));
}

SvcResult<std::vector<std::string>> TwoStepService::enable(int userId, const std::string& code) {
    using R = SvcResult<std::vector<std::string>>;
    auto row = db_.queryOne("SELECT id, totp_secret_enc, totp_enabled_at FROM users WHERE id = $1",
                            {std::to_string(userId)});
    if (!row) return R::err(ServiceError::notFound("User not found"));
    if (!row->isNull("totp_enabled_at")) {
        return R::err(ServiceError::conflict("Two-step login is already on"));
    }
    if (row->isNull("totp_secret_enc")) {
        return R::err(ServiceError::badRequest("Start two-step setup first"));
    }
    auto secret = loadSecret(*row);
    if (!secret) return R::err(ServiceError::internal("Two-step secret unreadable"));
    auto step = Totp::matchStep(*secret, code, nowUnix());
    if (!step) return R::err(ServiceError::badRequest("That code is not right. Check the time on your phone and try again."));
    int n = db_.execute(
        "UPDATE users SET totp_enabled_at = NOW(), totp_last_step = $2 "
        "WHERE id = $1 AND totp_enabled_at IS NULL",
        {std::to_string(userId), std::to_string(*step)});
    if (n != 1) return R::err(ServiceError::conflict("Two-step login is already on"));
    auto codes = makeRecoveryCodes(userId);
    Logger::info("auth", "Two-step login turned on", {{"user_id", userId}});
    return R::ok(std::move(codes));
}

SvcResult<bool> TwoStepService::verify(int userId, const std::string& rawCode) {
    auto row = db_.queryOne(
        "SELECT id, totp_secret_enc, totp_enabled_at FROM users WHERE id = $1",
        {std::to_string(userId)});
    if (!row || row->isNull("totp_enabled_at")) return SvcResult<bool>::ok(false);

    std::string code;
    for (char c : rawCode) {
        if (c != ' ') code += c;
    }

    if (isSixDigits(code)) {
        auto secret = loadSecret(*row);
        if (!secret) return SvcResult<bool>::err(ServiceError::internal("Two-step secret unreadable"));
        auto step = Totp::matchStep(*secret, code, nowUnix());
        if (!step) return SvcResult<bool>::ok(false);
        // Each step once: the update only lands when this step is newer than the last.
        int n = db_.execute(
            "UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2",
            {std::to_string(userId), std::to_string(*step)});
        return SvcResult<bool>::ok(n == 1);
    }

    const std::string normalized = normalizeRecoveryCode(code);
    if (normalized.size() != 10) return SvcResult<bool>::ok(false);
    auto hashes = recoveryHashCandidates(normalized);
    while (hashes.size() < 3) hashes.push_back(hashes.back());
    auto used = db_.query(
        "UPDATE user_recovery_codes SET used_at = NOW() "
        "WHERE id = (SELECT id FROM user_recovery_codes "
        "            WHERE user_id = $1 AND code_hash IN ($2, $3, $4) AND used_at IS NULL LIMIT 1) "
        "AND used_at IS NULL RETURNING id",
        {std::to_string(userId), hashes[0], hashes[1], hashes[2]});
    if (!used.empty()) {
        Logger::info("auth", "Recovery code used", {{"user_id", userId}});
        return SvcResult<bool>::ok(true);
    }
    return SvcResult<bool>::ok(false);
}

SvcResult<std::vector<std::string>> TwoStepService::regenerateRecoveryCodes(int userId) {
    using R = SvcResult<std::vector<std::string>>;
    if (!isEnabled(userId)) return R::err(ServiceError::badRequest("Two-step login is off"));
    auto codes = makeRecoveryCodes(userId);
    Logger::info("auth", "Recovery codes replaced", {{"user_id", userId}});
    return R::ok(std::move(codes));
}

SvcResult<void> TwoStepService::resetUser(int userId) {
    int n = db_.execute(
        "UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = 0 "
        "WHERE id = $1",
        {std::to_string(userId)});
    if (n != 1) return SvcResult<void>::err(ServiceError::notFound("User not found"));
    db_.execute("DELETE FROM user_recovery_codes WHERE user_id = $1", {std::to_string(userId)});
    Logger::info("auth", "Two-step login turned off", {{"user_id", userId}});
    return SvcResult<void>::ok();
}

std::string TwoStepService::currentCodeForTesting(int userId, int64_t unixSeconds) {
    auto row = db_.queryOne("SELECT id, totp_secret_enc FROM users WHERE id = $1",
                            {std::to_string(userId)});
    if (!row) return "";
    auto secret = loadSecret(*row);
    return secret ? Totp::codeAt(*secret, Totp::stepFor(unixSeconds)) : "";
}

} // namespace forge
