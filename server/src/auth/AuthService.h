#pragma once

#include "../db/Database.h"
#include "AccountCeiling.h"
#include "LoginLockout.h"
#include "PasswordBudget.h"
#include "SessionRevocations.h"
#include "TwoStepService.h"
#include "../services/SchedulerService.h"
#include "../util/Config.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <functional>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>

namespace forge {

struct JwtClaims {
    int userId;
    std::string role;
    int64_t expiresAt;
};

// Step 1 of a login (loginBegin): the account (if any), the hash to check the
// password against (a dummy one for an unknown name), and its lockout keys.
struct LoginAttempt {
    std::optional<Row> user;
    std::string passwordHash;
    std::string accountKey;  // "id:N", or "name:<lowercased>" for an unknown name
    std::string lockKey;     // accountKey + "@" + client IP (S-05)
    std::string clientIp;
};

struct AuthResult {
    std::string accessToken;
    std::string refreshToken;
    JsonValue user;
    // Set instead of the tokens when the password was right but the account has
    // two-step login on: the client sends it back with a code to
    // POST /auth/login/two-step (completeTwoStep).
    std::string twoStepToken;
};

class AuthService {
public:
    AuthService(Database& db, const Config& config);

    // familyId: the refresh-token family (one login) the token belongs to, sent as
    // the "fid" claim so signing out of that login refuses it at once (E5). Empty for
    // tokens with no login behind them (tests, tools); those carry no claim.
    std::string createAccessToken(int userId, const std::string& role,
                                  const std::string& familyId = "");
    std::optional<JwtClaims> validateAccessToken(const std::string& token);

    // Games pass (fix list 80): the credential for /games/* (an iframe can't send
    // a Bearer header). A JWT with aud "games", 12 h, signed with its own key, so
    // it is refused everywhere else and an access token is refused on /games/*.
    static constexpr const char* kGamePassAudience = "games";
    static constexpr int kGamePassTtlSeconds = 12 * 60 * 60;
    std::string createGamePass(int userId, const std::string& role);
    std::optional<JwtClaims> validateGamePass(const std::string& token);

    // Media token (public-Forge, lane L2): the only credential allowed in a URL
    // (<audio>/<img> src, ?token=). A JWT with aud "media", same lifetime as an
    // access token, signed with its own key: validateAccessToken refuses it, and the
    // auth middleware accepts it from the query string on GET/HEAD only.
    static constexpr const char* kMediaAudience = "media";
    std::string createMediaToken(int userId, const std::string& role);
    std::optional<JwtClaims> validateMediaToken(const std::string& token);
    // Whether a full access token is still accepted in ?token= (clients from before
    // the media token). server.conf query_access_token, default true.
    bool allowQueryAccessToken() const { return allowQueryAccessToken_; }

    // E3: the problem with a password being set (sign-up, change, bootstrap), or
    // nullopt when it is fine: 12 to 256 characters counted as UTF-8 code points, and
    // no trailing \r or \n (a pasted line end). `label` starts the message
    // ("Password", "New password"). Sign-in never applies it: it compares as typed.
    static std::optional<std::string> passwordProblem(const std::string& password,
                                                      const std::string& label = "Password");
    // E2: a typed username or email as Forge matches it: spaces trimmed. Lookups then
    // compare lower(...) (unique indexes, migration 040).
    static std::string normalizeIdentifier(const std::string& typed);
    // E2: another account already has this email, ignoring case.
    bool emailTaken(const std::string& email, int exceptUserId);

    // BadRequest (validation, invalid or used invite), Conflict (username or email
    // taken, ignoring case), Internal (database failure).
    SvcResult<AuthResult> signup(const std::string& username,
                                 const std::string& email,
                                 const std::string& password,
                                 const std::string& inviteCode,
                                 // Argon2 hash made off the loop (audit A-18); empty = hash here.
                                 const std::string& passwordHash = "");

    // Unauthorized("Invalid credentials") for an unknown user or wrong password;
    // TooManyRequests (with Retry-After) while the account is locked out at this
    // client IP, or slowed by the per-account ceiling (S-05). The name is trimmed and
    // matched ignoring case (E2); the password is compared exactly as typed. Every
    // failure is logged at info with the client IP (for fail2ban/CrowdSec).
    SvcResult<AuthResult> login(const std::string& usernameOrEmail,
                                const std::string& password,
                                const std::string& clientIp = "");
    // login() in two halves, so the Argon2 check between them can run off the
    // event loop (audit A-18): loginBegin (lookup, lockout, password-check cap),
    // then Crypto::verifyPassword(password, attempt.passwordHash) anywhere, then
    // loginFinish on the loop.
    SvcResult<LoginAttempt> loginBegin(const std::string& usernameOrEmail,
                                       const std::string& clientIp);
    SvcResult<AuthResult> loginFinish(const LoginAttempt& attempt, bool passwordOk,
                                      const std::string& password);

    // Account + client IP lockout (login_lockout_* config keys) and the per-account
    // ceiling over every IP (login_ceiling_* keys), S-05. Event loop sweeps both.
    LoginLockout& loginLockout() { return lockout_; }
    AccountCeiling& accountCeiling() { return ceiling_; }
    // Server-wide password-check cap (password_checks_per_second). Returns a 429
    // error with Retry-After when over it; call before any Argon2 work.
    std::optional<ServiceError> takePasswordCheck();

    // Two-step login, step 2: the token from login() plus an authenticator or
    // recovery code. Unauthorized for a wrong code or an expired/invalid token,
    // TooManyRequests while the account is locked (wrong codes count toward it).
    static constexpr const char* kTwoStepAudience = "two_step";
    static constexpr int kTwoStepTtlSeconds = 5 * 60;
    SvcResult<AuthResult> completeTwoStep(const std::string& twoStepToken,
                                          const std::string& code,
                                          const std::string& clientIp = "");

    // Re-check a signed-in user's password before a sensitive change (two-step
    // setup or turning it off). BadRequest("Current password is incorrect") when
    // wrong (counts toward the lockout), TooManyRequests while locked.
    SvcResult<void> confirmPassword(int userId, const std::string& password);
    // confirmPassword() in two halves (audit A-18): confirmBegin returns the
    // stored hash after the lockout and cap checks (`checks` = Argon2 runs the
    // caller will do, e.g. 2 for verify + new hash); confirmFinish records it.
    SvcResult<std::string> confirmBegin(int userId, int checks = 1);
    SvcResult<void> confirmFinish(int userId, bool passwordOk);

    TwoStepService& twoStep() { return twoStep_; }

    // Sign out every session of one user (0 = every user): deletes the refresh
    // sessions and refuses access tokens issued up to now, so the sign-out is
    // immediate rather than after the 15-minute token life. Kept across restarts
    // (S-10) and closes the user's open WebSockets through the hook below (T1).
    // Returns sessions deleted.
    int revokeAllSessions(int userId);
    // Called by revokeAllSessions with the user id (0 = every user), on the caller's
    // thread. The Server sets it to close those WebSockets on the event loop (T1).
    void setSignedOutEverywhereHook(std::function<void(int userId)> hook) {
        signedOutHook_ = std::move(hook);
    }

    // A fresh access + refresh token pair (a new session) for a user who is already
    // signed in, e.g. after a password change ended every other session.
    std::pair<std::string, std::string> issueTokens(int userId, const std::string& role);

    // Refresh: validate token hash in sessions, rotate, return new token + user info.
    // Unauthorized on every failure.
    struct RefreshResult {
        std::string newRefreshToken;
        int userId;
        std::string role;
        std::string familyId;  // for createAccessToken (E5)
    };
    SvcResult<RefreshResult> refreshSession(const std::string& refreshToken);

    // Logout: delete the whole login (session family) the refresh token belongs to,
    // and refuse that login's access tokens for the rest of their life (E5).
    void revokeSession(const std::string& refreshToken);

    // Delete sessions past expires_at. Returns rows deleted.
    int deleteExpiredSessions();
    // Daily "session_cleanup" job on the shared scheduler (queues the next run first).
    void schedule(SchedulerService& scheduler);

    // A rotated-out refresh token seen again within this many seconds is refused without
    // revoking the family (two tabs refreshing at once); later it revokes the family.
    static constexpr int kReuseGraceSeconds = 60;
    static constexpr const char* kCleanupJobType = "session_cleanup";
    static constexpr int kCleanupIntervalSeconds = 24 * 60 * 60;

    int refreshTtlSeconds() const { return refreshTtlSeconds_; }

private:
    // A new login (session family); its family id goes to *familyId when given.
    std::string createRefreshToken(int userId, std::string* familyId = nullptr);
    std::string gamePassKey() const;
    std::string twoStepKey() const;
    // Tokens for a user row that passed every check; updates last_active.
    AuthResult issueLogin(const Row& userRow, const std::string& password);
    void logLoginFailure(const LoginAttempt& attempt, const char* reason, int lockSeconds);
    int64_t issueMillis(int userId) const;
    bool signedOutSince(int userId, const JsonValue& payload) const;
    std::string mediaKey() const;

    Database& db_;
    LoginLockout lockout_;
    AccountCeiling ceiling_;
    int passwordChecksPerSecond_;
    PasswordBudget passwordBudget_;
    PasswordBudget::Clock::time_point lastBusyLog_{};
    std::string jwtSecret_;
    TwoStepService twoStep_;
    int accessTtlSeconds_;
    int refreshTtlSeconds_;
    bool allowQueryAccessToken_ = true;
    // Sign-outs that refuse tokens before they expire (revokeAllSessions, logout),
    // in memory and in session_revocations (S-10).
    SessionRevocations revocations_;
    std::function<void(int)> signedOutHook_;
};

} // namespace forge
