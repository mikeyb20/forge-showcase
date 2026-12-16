#pragma once

#include "../db/Database.h"
#include "../util/ServiceError.h"

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace forge {

// Two-step login with an authenticator app (TOTP, RFC 6238) plus one-time
// recovery codes (public-Forge plan, lane L3).
//
// Storage (migration 035): the secret is encrypted at rest, so a database copy alone
// doesn't hold working secrets. The key comes from totp_key (FORGE_TOTP_KEY, 64 hex,
// audit S-06) when set, else from jwt_secret as before. With totp_key set, secrets
// still under the old jwt_secret key are read with it and moved to the new key at
// startup (reencryptSecrets), after which rotating jwt_secret no longer touches
// two-step. Losing or changing totp_key makes every secret unreadable: affected users
// then need an admin reset (resetUser).
//
// Recovery codes are kept only as HMAC-SHA256 hashes keyed on a key derived from
// totp_key (else jwt_secret) (audit S-11); rows from before that are plain SHA-256
// and still verify. They are random 50-bit values, so a slow hash adds nothing.
//
// Password checks and the per-account lockout stay in AuthService; this class
// only knows secrets and codes.
class TwoStepService {
public:
    static constexpr int kRecoveryCodeCount = 10;
    static constexpr const char* kIssuer = "Forge";

    // totpKeyHex: totp_key, empty or exactly 64 hex characters (std::invalid_argument
    // otherwise; validateStartupConfig refuses it earlier with a clearer message).
    TwoStepService(Database& db, const std::string& jwtSecret, const std::string& totpKeyHex = "");

    // True when a valid totp_key is set (the secrets' own key).
    bool hasOwnKey() const { return hasOwnKey_; }
    // Whether s is a usable totp_key: exactly 64 hex characters.
    static bool isValidKey(const std::string& s);

    // With totp_key set: every stored secret still under the old jwt_secret key is
    // re-encrypted with the totp_key one (audit S-06). Idempotent: rows already on
    // the new key are not touched. onlyUser limits it to one account (tests).
    // Without totp_key it does nothing.
    struct Rekey {
        int moved = 0;       // re-encrypted from the old key
        int current = 0;     // already on the new key
        int unreadable = 0;  // neither key opens it (left as it is)
    };
    Rekey reencryptSecrets(std::optional<int> onlyUser = std::nullopt);

    struct Status {
        bool enabled = false;
        bool setupPending = false;  // secret made, first code not yet confirmed
        int recoveryCodesLeft = 0;
    };
    SvcResult<Status> status(int userId);

    // New secret for the user (replaces a pending one). Conflict when already on.
    struct Setup {
        std::string secret;      // base32, for typing into the app
        std::string otpauthUri;  // for a QR code
    };
    SvcResult<Setup> beginSetup(int userId, const std::string& accountLabel);

    // Confirm the first code: turns two-step on and returns fresh recovery codes
    // (shown once). BadRequest for no pending setup; Unauthorized for a wrong code.
    SvcResult<std::vector<std::string>> enable(int userId, const std::string& code);

    // True when `code` is a current authenticator code (each step accepted once) or
    // an unused recovery code (used up here). False when two-step is off or the code
    // is wrong. Internal on a database or decryption failure.
    SvcResult<bool> verify(int userId, const std::string& code);

    // True when the user has two-step turned on.
    bool isEnabled(int userId);

    // New set of recovery codes; the old ones stop working.
    SvcResult<std::vector<std::string>> regenerateRecoveryCodes(int userId);

    // Turn two-step off and forget the secret and codes (user disable or admin reset).
    // NotFound for an unknown user.
    SvcResult<void> resetUser(int userId);

    // For tests: the code the app would show now for the user's stored secret.
    std::string currentCodeForTesting(int userId, int64_t unixSeconds);

private:
    std::string encryptSecret(const std::string& secret) const;
    std::optional<std::string> decryptSecret(const std::string& stored) const;
    static std::optional<std::string> openBox(const std::string& stored, const std::string& key);
    // The stored hash of a normalized recovery code under each key it may have been
    // made with: current HMAC, the jwt_secret HMAC (when totp_key is set), legacy SHA-256.
    std::vector<std::string> recoveryHashCandidates(const std::string& normalized) const;
    std::optional<std::string> loadSecret(const Row& row) const;
    std::vector<std::string> makeRecoveryCodes(int userId);
    static std::string normalizeRecoveryCode(const std::string& code);

    Database& db_;
    bool hasOwnKey_ = false;
    std::string key_;             // 32 bytes for crypto_secretbox: totp_key's when set
    std::string legacyKey_;       // the jwt_secret-derived one (read-only once key_ is own)
    std::string recoveryKey_;     // HMAC key for recovery codes: totp_key's when set
    std::string legacyRecoveryKey_;  // jwt_secret-derived, accepted when totp_key is set
};

} // namespace forge
