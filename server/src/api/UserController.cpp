#include "UserController.h"
#include "../services/TagService.h"
#include "ActivityController.h"
#include "../core/Connection.h"
#include "../core/OffLoop.h"
#include "../core/WebSocket.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../db/SqlTime.h"
#include "../services/FileService.h"
#include "../util/Constants.h"
#include "../util/CookieUtil.h"
#include "../util/Crypto.h"
#include "../util/FileUtil.h"
#include "../util/ImageHelper.h"
#include "../util/ImageUtil.h"
#include "../util/Logger.h"
#include "../util/MultipartParser.h"
#include "../util/StringUtil.h"
#include "../util/UserJson.h"

#include <filesystem>

namespace forge {

UserController::UserController(AuthService& authService, Database& db,
                               ActivityController* activityController,
                               const std::string& storagePath)
    : authService_(authService), db_(db),
      activityController_(activityController), storagePath_(storagePath) {}

bool UserController::requireJsonFields(RequestContext& ctx, const std::vector<std::string>& fields) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Request body must be JSON"));
        return false;
    }
    const auto& body = *ctx.parsedBody;
    std::string missing;
    for (const auto& field : fields) {
        if (!body.contains(field) || !body[field].is_string()) {
            if (!missing.empty()) missing += ", ";
            missing += field;
        }
    }
    if (!missing.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing required fields: " + missing));
        return false;
    }
    return true;
}

bool UserController::validateAndAddField(RequestContext& ctx, const JsonValue& body,
                                         const std::string& fieldName, bool nullable,
                                         UpdateBuilder& b, size_t maxLength,
                                         const std::vector<std::string>& allowedValues) {
    if (!body.contains(fieldName)) return true;

    const auto& val = body[fieldName];
    if (!val.is_string() && !(nullable && val.is_null())) {
        ctx.respond(HttpResponse::badRequest(fieldName + " must be a string"));
        return false;
    }
    if (val.is_string()) {
        std::string str = val.get<std::string>();
        if (maxLength > 0 && str.size() > maxLength) {
            ctx.respond(HttpResponse::badRequest(
                fieldName + " must be at most " + std::to_string(maxLength) + " characters"));
            return false;
        }
        if (!allowedValues.empty()) {
            bool found = false;
            for (const auto& av : allowedValues) {
                if (str == av) { found = true; break; }
            }
            if (!found) {
                std::string valsList;
                for (size_t i = 0; i < allowedValues.size(); i++) {
                    if (i > 0) valsList += ", ";
                    valsList += allowedValues[i];
                }
                ctx.respond(HttpResponse::badRequest(
                    fieldName + " must be one of: " + valsList));
                return false;
            }
        }
        b.setClauses.push_back(fieldName + " = $" + std::to_string(b.paramIndex++));
        b.params.push_back(str);
    } else {
        b.setClauses.push_back(fieldName + " = NULL");
    }
    return true;
}

// Audit A-2: the refresh token goes in the JSON body only for native clients (the
// phone app, scripts). A browser request always carries Origin (every POST) or
// Sec-Fetch-Mode, and a browser keeps the token in the HttpOnly cookie, so a
// same-origin script can never read a 7-day token from a response body.
bool UserController::wantsRefreshTokenInBody(const RequestContext& ctx) {
    return ctx.request.getHeader("origin").empty() &&
           ctx.request.getHeader("sec-fetch-mode").empty();
}

void UserController::respondWithTokens(RequestContext& ctx, const AuthResult& authResult) {
    JsonValue responseBody;
    responseBody["access_token"] = authResult.accessToken;
    // For URLs only (<audio>/<img> ?token=): read-only, can't call the API.
    responseBody["media_token"] =
        authService_.createMediaToken(authResult.user["id"].get<int>(), authResult.user["role"].get<std::string>());
    // Audit A-2: only apps (no Origin / Sec-Fetch-Mode) get the refresh token in the
    // body; browsers keep it in the HttpOnly cookie only.
    if (wantsRefreshTokenInBody(ctx)) responseBody["refresh_token"] = authResult.refreshToken;
    responseBody["user"] = authResult.user;

    auto response = HttpResponse::ok(responseBody.dump());
    response.setHeader("Set-Cookie",
        CookieUtil::buildRefreshCookie(authResult.refreshToken, authService_.refreshTtlSeconds(),
                                       CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

void UserController::signup(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"username", "email", "password", "invite_code"})) return;

    const auto& body = *ctx.parsedBody;

    std::string username = body["username"].get<std::string>();
    std::string email = body["email"].get<std::string>();
    std::string password = body["password"].get<std::string>();
    std::string inviteCode = body["invite_code"].get<std::string>();

    // Cheap checks first, so nobody spends an Argon2 run on a doomed request.
    if (auto problem = AuthService::passwordProblem(password)) {
        ctx.respond(HttpResponse::badRequest(*problem));
        return;
    }
    if (auto busy = authService_.takePasswordCheck()) {
        ctx.respond(mapServiceError(*busy));
        return;
    }
    offLoop<std::string>(
        ctx, passwordWorker_, loopQueue_,
        [password] { return Crypto::hashPassword(password); },
        [this, username, email, password, inviteCode](RequestContext& rc, std::string hash) {
            auto result = authService_.signup(username, email, password, inviteCode, hash);
            if (!result) {
                rc.respond(mapServiceError(result.error()));
                return;
            }
            auto authResult = result.takeValue();
            int newUserId = authResult.user["id"].get<int>();
            if (activityController_) {
                activityController_->logActivity(newUserId, "user.signup", "user", newUserId);
            }
            respondWithTokens(rc, authResult);
        });
}

void UserController::login(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"username_or_email", "password"})) return;

    const auto& body = *ctx.parsedBody;

    std::string usernameOrEmail = body["username_or_email"].get<std::string>();
    std::string password = body["password"].get<std::string>();

    // Effective client IP (trusted-proxy XFF), else the socket peer: goes on the
    // failed-login log line that fail2ban/CrowdSec read.
    const std::string clientIp = ctx.clientIp.empty() ? ctx.connection.clientIp : ctx.clientIp;
    auto begun = authService_.loginBegin(usernameOrEmail, clientIp);
    if (!begun) {
        ctx.respond(mapServiceError(begun.error()));
        return;
    }
    // The Argon2 check runs off the event loop (audit A-18).
    auto attempt = std::make_shared<LoginAttempt>(begun.takeValue());
    const std::string hash = attempt->passwordHash;
    offLoop<bool>(
        ctx, passwordWorker_, loopQueue_,
        [password, hash] { return Crypto::verifyPassword(password, hash); },
        [this, attempt, password](RequestContext& rc, bool ok) {
            respondToLogin(rc, authService_.loginFinish(*attempt, ok, password));
        });
}

void UserController::respondToLogin(RequestContext& ctx, SvcResult<AuthResult> result) {
    if (!result) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    auto authResult = result.takeValue();
    if (!authResult.twoStepToken.empty()) {
        // Password right, two-step on: no tokens yet, only the ticket for step 2.
        JsonValue pending;
        pending["two_step_required"] = true;
        pending["two_step_token"] = authResult.twoStepToken;
        pending["expires_in"] = AuthService::kTwoStepTtlSeconds;
        ctx.respond(HttpResponse::ok(pending.dump()));
        return;
    }
    int loginUserId = authResult.user["id"].get<int>();
    if (activityController_) {
        activityController_->logActivity(loginUserId, "user.login", "user", loginUserId);
    }

    respondWithTokens(ctx, authResult);
}

void UserController::withConfirmedPassword(RequestContext& ctx, const std::string& password,
                                           std::function<void(RequestContext&)> then) {
    auto hash = authService_.confirmBegin(ctx.userId);
    if (!hash) {
        ctx.respond(mapServiceError(hash.error()));
        return;
    }
    const std::string stored = hash.value();
    offLoop<bool>(
        ctx, passwordWorker_, loopQueue_,
        [password, stored] { return Crypto::verifyPassword(password, stored); },
        [this, then = std::move(then)](RequestContext& rc, bool ok) {
            if (auto r = authService_.confirmFinish(rc.userId, ok); r.isErr()) {
                rc.respond(mapServiceError(r.error()));
                return;
            }
            then(rc);
        });
}

// Extract the refresh token from either the HttpOnly cookie (web) or the JSON
// request body (native clients). Web path takes precedence so a body value
// can't override a browser's cookie.
static std::string extractRefreshToken(RequestContext& ctx) {
    std::string cookieHeader = ctx.request.getHeader("cookie");
    std::string token = CookieUtil::extractCookie(cookieHeader, "refresh_token");
    if (!token.empty()) return token;
    if (ctx.parsedBody && ctx.parsedBody->contains("refresh_token") &&
        (*ctx.parsedBody)["refresh_token"].is_string()) {
        return (*ctx.parsedBody)["refresh_token"].get<std::string>();
    }
    return {};
}

// Audit S-03: the refresh cookie rides along with any request from the same host, and a
// page on another port of that host (the games origin) is "same-site". Only Forge's own
// pages, and apps that send no Origin, may turn the cookie into a token or end it.
bool UserController::refusedAsCrossSite(RequestContext& ctx) const {
    const std::string site = StringUtil::toLower(ctx.request.getHeader("sec-fetch-site"));
    const bool otherSite = site == "same-site" || site == "cross-site";
    if (!otherSite && WebSocketManager::originAllowed(ctx.request.getHeader("origin"),
                                                      ctx.request.getHeader("host"),
                                                      ctx.request.getHeader("x-forwarded-host"),
                                                      allowedOrigins_)) {
        return false;
    }
    Logger::warn("auth", "Session request refused: not from Forge's own pages",
                 {{"request_id", ctx.requestId}, {"path", ctx.request.path},
                  {"origin", ctx.request.getHeader("origin")}, {"sec_fetch_site", site}});
    ctx.respond(HttpResponse::forbidden("Not allowed from this page"));
    return true;
}

void UserController::refresh(RequestContext& ctx) {
    if (refusedAsCrossSite(ctx)) return;
    std::string refreshToken = extractRefreshToken(ctx);

    if (refreshToken.empty()) {
        ctx.respond(HttpResponse::unauthorized("Missing refresh token"));
        return;
    }

    auto result = authService_.refreshSession(refreshToken);
    if (!result) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    auto refreshResult = result.takeValue();
    std::string accessToken = authService_.createAccessToken(refreshResult.userId, refreshResult.role,
                                                             refreshResult.familyId);

    JsonValue responseBody;
    responseBody["access_token"] = accessToken;
    responseBody["media_token"] = authService_.createMediaToken(refreshResult.userId, refreshResult.role);
    if (wantsRefreshTokenInBody(ctx)) responseBody["refresh_token"] = refreshResult.newRefreshToken;

    auto response = HttpResponse::ok(responseBody.dump());
    response.setHeader("Set-Cookie",
        CookieUtil::buildRefreshCookie(refreshResult.newRefreshToken, authService_.refreshTtlSeconds(),
                                       CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

void UserController::logout(RequestContext& ctx) {
    if (refusedAsCrossSite(ctx)) return;
    std::string refreshToken = extractRefreshToken(ctx);

    if (!refreshToken.empty()) {
        authService_.revokeSession(refreshToken);
    }

    // Convention: void operations return {"message":"..."}, domain reads return the object directly
    JsonValue responseBody;
    responseBody["message"] = "Logged out";

    auto response = HttpResponse::ok(responseBody.dump());
    response.setHeader("Set-Cookie", CookieUtil::clearRefreshCookie(CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

// ─── Profile endpoints ──────────────────────────────────────

void UserController::getMe(RequestContext& ctx) {
    // Prepared once per connection (item 21, 1h): /users/me is asked on every page load.
    auto row = db_.queryOnePrepared("user_me", "SELECT * FROM users WHERE id = $1",
                                    {std::to_string(ctx.userId)});
    if (!row) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    ctx.respond(HttpResponse::ok(fullUserToJson(*row).dump()));
}

void UserController::updateMe(RequestContext& ctx) {
    // A changed email needs the current password (audit A-17), checked off the
    // event loop (A-18) before the update runs.
    if (ctx.parsedBody && ctx.parsedBody->is_object() && ctx.parsedBody->contains("email") &&
        (*ctx.parsedBody)["email"].is_string() && ctx.parsedBody->contains("current_password") &&
        (*ctx.parsedBody)["current_password"].is_string()) {
        auto current = db_.queryOne("SELECT email FROM users WHERE id = $1",
                                    {std::to_string(ctx.userId)});
        if (current && current->get("email") != (*ctx.parsedBody)["email"].get<std::string>()) {
            withConfirmedPassword(ctx, (*ctx.parsedBody)["current_password"].get<std::string>(),
                                  [this](RequestContext& c) { applyProfileUpdate(c, true); });
            return;
        }
    }
    applyProfileUpdate(ctx, false);
}

void UserController::applyProfileUpdate(RequestContext& ctx, bool passwordConfirmed) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Request body must be JSON"));
        return;
    }

    const auto& body = *ctx.parsedBody;
    UpdateBuilder b;

    if (!validateAndAddField(ctx, body, "display_name", true, b,
                             constants::MAX_DISPLAY_NAME_LENGTH)) return;
    if (!validateAndAddField(ctx, body, "bio", true, b)) return;

    // Email requires a uniqueness check the generic helper can't cover
    if (body.contains("email")) {
        if (!body["email"].is_string()) {
            ctx.respond(HttpResponse::badRequest("email must be a string"));
            return;
        }
        const std::string email = AuthService::normalizeIdentifier(body["email"].get<std::string>());
        if (!StringUtil::isValidEmail(email)) {
            ctx.respond(HttpResponse::badRequest("Invalid email address"));
            return;
        }
        auto current = db_.queryOne("SELECT email FROM users WHERE id = $1",
                                    {std::to_string(ctx.userId)});
        const bool changed = !current || current->get("email") != email;
        if (changed) {
            // Audit A-17: the email is how an account is found and recovered, so
            // changing it needs the current password, like a password change.
            if (!passwordConfirmed) {
                ctx.respond(HttpResponse::badRequest("Enter your current password to change your email"));
                return;
            }
            if (authService_.emailTaken(email, ctx.userId)) {  // ignoring case (E2)
                ctx.respond(HttpResponse::conflict("Email already in use"));
                return;
            }
            b.setClauses.push_back("email = $" + std::to_string(b.paramIndex++));
            b.params.push_back(email);
        }
    }

    if (!validateAndAddField(ctx, body, "theme_pref", false, b,
                             0, {"dark", "light", "system"})) return;

    if (b.setClauses.empty()) {
        ctx.respond(HttpResponse::badRequest("No valid fields to update"));
        return;
    }

    std::string sql = "UPDATE users SET ";
    for (size_t i = 0; i < b.setClauses.size(); i++) {
        if (i > 0) sql += ", ";
        sql += b.setClauses[i];
    }
    sql += " WHERE id = $" + std::to_string(b.paramIndex);
    sql += " RETURNING *";
    b.params.push_back(std::to_string(ctx.userId));

    auto rows = db_.query(sql, b.params);
    if (rows.empty()) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    if (activityController_) {
        JsonValue meta;
        JsonValue fields = JsonValue::array();
        for (const auto& clause : b.setClauses) {
            // Each clause is "fieldname = $N" or "fieldname = NULL"
            auto sep = clause.find(" = ");
            if (sep != std::string::npos) {
                fields.push_back(clause.substr(0, sep));
            }
        }
        meta["fields"] = std::move(fields);
        activityController_->logActivity(ctx.userId, "user.profile_update",
                                         "user", ctx.userId, meta.dump());
    }

    Logger::debug("auth", "Profile updated",
                  {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});

    ctx.respond(HttpResponse::ok(fullUserToJson(rows[0]).dump()));
}

void UserController::changePassword(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"current_password", "new_password"})) return;

    const auto& body = *ctx.parsedBody;

    std::string currentPassword = body["current_password"].get<std::string>();
    std::string newPassword = body["new_password"].get<std::string>();

    if (auto problem = AuthService::passwordProblem(newPassword, "New password")) {
        ctx.respond(HttpResponse::badRequest(*problem));
        return;
    }

    // The current password is checked under the account lockout and the
    // server-wide cap (400 wrong, 429 locked or busy; two Argon2 runs: check the
    // old one, hash the new one), both off the event loop (audit A-18).
    auto stored = authService_.confirmBegin(ctx.userId, 2);
    if (!stored) {
        ctx.respond(mapServiceError(stored.error()));
        return;
    }
    const std::string storedHash = stored.value();
    offLoop<std::string>(
        ctx, passwordWorker_, loopQueue_,
        [currentPassword, newPassword, storedHash] {
            // Empty = the current password was wrong (no new hash is made then).
            return Crypto::verifyPassword(currentPassword, storedHash)
                ? Crypto::hashPassword(newPassword) : std::string();
        },
        [this](RequestContext& rc, std::string newHash) {
            if (auto r = authService_.confirmFinish(rc.userId, !newHash.empty()); r.isErr()) {
                rc.respond(mapServiceError(r.error()));
                return;
            }
            storeNewPassword(rc, newHash);
        });
}

void UserController::storeNewPassword(RequestContext& ctx, const std::string& newHash) {
    int affected = db_.execute("UPDATE users SET password_hash = $1 WHERE id = $2",
                               {newHash, std::to_string(ctx.userId)});
    if (affected == 0) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    if (activityController_) {
        activityController_->logActivity(ctx.userId, "user.password_change",
                                         "user", ctx.userId);
    }

    // Audit A-17: a new password ends every other session (and refuses their access
    // tokens at once). This device gets a fresh session in the reply so it stays in.
    int ended = authService_.revokeAllSessions(ctx.userId);
    auto [access, refresh] = authService_.issueTokens(ctx.userId, ctx.userRole);

    Logger::info("auth", "Password changed",
                 {{"request_id", ctx.requestId}, {"user_id", ctx.userId}, {"sessions_ended", ended}});

    JsonValue out;
    out["message"] = "Password updated";
    out["access_token"] = access;
    out["media_token"] = authService_.createMediaToken(ctx.userId, ctx.userRole);
    if (wantsRefreshTokenInBody(ctx)) out["refresh_token"] = refresh;
    auto response = HttpResponse::ok(out.dump());
    response.setHeader("Set-Cookie",
        CookieUtil::buildRefreshCookie(refresh, authService_.refreshTtlSeconds(),
                                       CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

void UserController::getPublicProfile(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto row = db_.queryOne(
        "SELECT id, username, display_name, bio, avatar_path, created_at FROM users WHERE id = $1",
        {std::to_string(*id)});
    if (!row) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    ctx.respond(HttpResponse::ok(publicUserToJson(*row).dump()));
}

// ─── Avatar upload ───────────────────────────────────────────

void UserController::uploadAvatar(RequestContext& ctx) {
    auto maybeParts = parseMultipart(ctx);
    if (!maybeParts) return;
    auto& parts = *maybeParts;

    // Find the avatar part (named "avatar" or first file part)
    const MultipartPart* avatarPart = nullptr;
    for (const auto& part : parts) {
        if (part.name == "avatar" || !part.filename.empty()) {
            avatarPart = &part;
            break;
        }
    }

    if (!avatarPart || avatarPart->filename.empty()) {
        ctx.respond(HttpResponse::badRequest("No avatar file found in upload"));
        return;
    }

    // 4. Validate MIME type via magic bytes
    auto detectedMime = ImageUtil::detectMimeType(
        reinterpret_cast<const unsigned char*>(avatarPart->data.data()),
        avatarPart->data.size());

    if (detectedMime != "image/jpeg" && detectedMime != "image/png" && detectedMime != "image/gif") {
        Logger::debug("file", "Avatar rejected: invalid format",
                      {{"request_id", ctx.requestId}, {"mime", detectedMime}});
        ctx.respond(HttpResponse::badRequest("Invalid image format. Supported: JPEG, PNG, GIF"));
        return;
    }

    // 5. Validate size (already limited by MAX_BODY_SIZE=5MB, but double-check)
    if (avatarPart->data.size() > 5 * 1024 * 1024) {
        ctx.respond(HttpResponse::badRequest("Avatar file too large (max 5MB)"));
        return;
    }

    // 6. Resize in forge-image-helper, off the event loop (audit S-07)
    offLoop<ResizedImage>(
        ctx, passwordWorker_, loopQueue_,
        [bytes = std::move(avatarPart->data)] {
            return ImageHelper::thumbnail(reinterpret_cast<const unsigned char*>(bytes.data()),
                                          bytes.size(), 256).image;
        },
        [this](RequestContext& rc, ResizedImage resized) {
            if (resized.data.empty()) {
                rc.respond(HttpResponse::serverError("Failed to process image"));
                return;
            }
            saveResizedAvatar(rc, resized, resized.mimeType == "image/png" ? "png" : "jpg");
        });
}

void UserController::saveResizedAvatar(RequestContext& ctx, const ResizedImage& resized,
                                       const std::string& ext) {
    std::string userId = std::to_string(ctx.userId);
    // /storage/avatars/ is served without login (img tags carry no token), so the
    // name must not be guessable: "<id>-<random>" instead of "<id>" (audit, from L2).
    std::string fileName = userId + "-" + Crypto::randomHex(12) + "." + ext;
    std::string avatarRelPath = "/storage/avatars/" + fileName;
    std::string avatarDiskPath = storagePath_ + "/avatars/" + fileName;

    // The current avatar, whatever its name (old "<id>.<ext>" or a random one).
    std::string oldDiskPath;
    int64_t oldSize = 0;
    auto current = db_.query("SELECT avatar_path FROM users WHERE id = $1", {userId});
    if (!current.empty()) {
        const std::string prefix = "/storage/avatars/";
        std::string oldRel = current[0].get("avatar_path");
        if (oldRel.rfind(prefix, 0) == 0) {
            std::string candidate = FileUtil::sanitizePath(
                "/avatars/" + oldRel.substr(prefix.size()), storagePath_);
            std::error_code ec;
            if (!candidate.empty() && std::filesystem::is_regular_file(candidate, ec)) {
                oldDiskPath = candidate;
                oldSize = static_cast<int64_t>(std::filesystem::file_size(candidate, ec));
            }
        }
    }

    // Write resized image to disk
    if (!FileUtil::writeChunked(avatarDiskPath, resized.data.data(), resized.data.size())) {
        ctx.respond(HttpResponse::serverError("Failed to save avatar file"));
        return;
    }

    auto newSize = static_cast<int64_t>(resized.data.size());
    auto sizeDelta = newSize - oldSize;
    auto rows = db_.query(
        "UPDATE users SET avatar_path = $1, storage_used_bytes = GREATEST(0, storage_used_bytes + $2) "
        "WHERE id = $3 RETURNING *",
        {avatarRelPath, std::to_string(sizeDelta), userId});

    if (rows.empty()) {
        std::filesystem::remove(avatarDiskPath);
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    // Remove the previous file, plus any legacy guessable "<id>.<ext>" copy.
    std::error_code ec;
    if (!oldDiskPath.empty() && oldDiskPath != avatarDiskPath) {
        std::filesystem::remove(oldDiskPath, ec);
    }
    for (const auto& legacyExt : {"jpg", "png"}) {
        std::filesystem::remove(storagePath_ + "/avatars/" + userId + "." + legacyExt, ec);
    }

    if (activityController_) {
        activityController_->logActivity(ctx.userId, "user.avatar_upload",
                                         "user", ctx.userId);
    }

    Logger::info("file", "Avatar uploaded",
                 {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});

    JsonValue response;
    response["avatar_path"] = avatarRelPath;
    ctx.respond(HttpResponse::ok(response.dump()));
}

// ─── Public profile by username ──────────────────────────────

void UserController::getPublicProfileByUsername(RequestContext& ctx) {
    auto username = parsePathString(ctx, "username");
    if (!username) return;

    auto row = db_.queryOne(
        "SELECT id, username, display_name, bio, avatar_path, created_at FROM users WHERE username = $1",
        {*username});
    if (!row) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    auto j = publicUserToJson(*row);

    // Add featured project count
    int userId = row->getInt("id");
    auto countRow = db_.queryOne(
        "SELECT COUNT(*) AS cnt FROM projects WHERE owner_id = $1 AND is_public = true AND is_featured = true",
        {std::to_string(userId)});
    if (countRow) {
        j["featured_project_count"] = countRow->getInt64("cnt");
    } else {
        j["featured_project_count"] = 0;
    }

    ctx.respond(HttpResponse::ok(j.dump()));
}

void UserController::getPublicProfileProjects(RequestContext& ctx) {
    auto username = parsePathString(ctx, "username");
    if (!username) return;

    auto userRow = db_.queryOne("SELECT id FROM users WHERE username = $1", {*username});
    if (!userRow) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    int userId = userRow->getInt("id");

    auto rows = db_.query(
        "SELECT p.id, p.owner_id, p.title, p.description_md, p.cover_image_path, "
        "p.github_url, p.demo_url, p.area, p.status, p.is_featured, p.is_public, p.created_at, p.updated_at, "
        + TagService::projectTagsJsonSql("p.id") + " as tags_json "
        "FROM projects p "
        "WHERE p.owner_id = $1 AND p.is_public = true AND p.is_featured = true "
        "ORDER BY p.updated_at DESC LIMIT 20",
        {std::to_string(userId)});

    JsonValue projects = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue j;
        j["id"] = row.getInt("id");
        j["owner_id"] = row.getInt("owner_id");
        j["title"] = row.get("title");
        j["description_md"] = row.getAsJson("description_md");
        j["cover_image_path"] = row.getAsJson("cover_image_path");
        j["github_url"] = row.getAsJson("github_url");
        j["demo_url"] = row.getAsJson("demo_url");
        j["area"] = row.getAsJson("area");
        j["status"] = row.getAsJson("status");
        j["is_featured"] = row.getBool("is_featured");
        j["is_public"] = row.getBool("is_public");
        j["created_at"] = pgToIso(row.get("created_at"));
        j["updated_at"] = pgToIso(row.get("updated_at"));
        j["owner_username"] = *username;

        if (!row.isNull("tags_json")) {
            try {
                j["tags"] = Json::parse(row.get("tags_json"));
            } catch (...) {
                j["tags"] = JsonValue::array();
            }
        } else {
            j["tags"] = JsonValue::array();
        }

        projects.push_back(std::move(j));
    }

    ctx.respond(HttpResponse::ok(projects.dump()));
}

// ─── Public showcase list (all public projects, paginated) ─────

// GET /api/v1/public/users/:username/showcase?cursor=&limit=
// Every public project for the user, ordered by sort_order then id, with the
// showcase fields (area, status, sort_order). Cursor is "sort_order,id".
void UserController::getPublicShowcaseProjects(RequestContext& ctx) {
    auto username = parsePathString(ctx, "username");
    if (!username) return;

    int limit = ctx.queryParamInt("limit", 50);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;

    auto userRow = db_.queryOne("SELECT id FROM users WHERE username = $1", {*username});
    if (!userRow) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    std::string sql =
        "SELECT p.id, p.title, p.description_md, p.github_url, p.demo_url, "
        "p.area, p.status, p.sort_order, p.is_featured, p.created_at, p.updated_at, "
        + TagService::projectTagsJsonSql("p.id") + " as tags_json "
        "FROM projects p "
        "WHERE p.owner_id = $1 AND p.is_public = true";
    std::vector<std::string> params = {std::to_string(userRow->getInt("id"))};

    std::string cursor = ctx.queryParam("cursor");
    if (!cursor.empty()) {
        auto comma = cursor.find(',');
        std::optional<int> order;
        std::optional<int> id;
        if (comma != std::string::npos) {
            order = StringUtil::toInt(cursor.substr(0, comma));
            id = StringUtil::toInt(cursor.substr(comma + 1));
        }
        if (!order || !id) {
            ctx.respond(HttpResponse::badRequest("Invalid cursor"));
            return;
        }
        sql += " AND (p.sort_order > $2 OR (p.sort_order = $2 AND p.id > $3))";
        params.push_back(std::to_string(*order));
        params.push_back(std::to_string(*id));
    }

    sql += " ORDER BY p.sort_order ASC, p.id ASC LIMIT $" + std::to_string(params.size() + 1);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue projects = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue j;
        j["id"] = row.getInt("id");
        j["title"] = row.get("title");
        j["description_md"] = row.getAsJson("description_md");
        j["github_url"] = row.getAsJson("github_url");
        j["demo_url"] = row.getAsJson("demo_url");
        j["area"] = row.getAsJson("area");
        j["status"] = row.getAsJson("status");
        j["sort_order"] = row.getInt("sort_order");
        j["is_featured"] = row.getBool("is_featured");
        j["created_at"] = pgToIso(row.get("created_at"));
        j["updated_at"] = pgToIso(row.get("updated_at"));
        j["owner_username"] = *username;
        j["tags"] = JsonValue::array();
        if (!row.isNull("tags_json")) {
            try {
                j["tags"] = Json::parse(row.get("tags_json"));
            } catch (...) {
            }
        }
        projects.push_back(std::move(j));
    }

    JsonValue result;
    result["projects"] = std::move(projects);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        result["next_cursor"] =
            std::to_string(last.getInt("sort_order")) + "," + std::to_string(last.getInt("id"));
    }
    ctx.respond(HttpResponse::ok(result.dump()));
}

// ─── User search (for sharing UI) ────────────────────────────

void UserController::searchUsers(RequestContext& ctx) {
    std::string query = ctx.queryParam("q");
    if (query.empty() || query.size() < 2) {
        ctx.respond(HttpResponse::ok("[]"));
        return;
    }

    std::string searchPattern = "%" + query + "%";
    auto rows = db_.query(
        "SELECT id, username, display_name, avatar_path FROM users "
        "WHERE id != $1 AND (username ILIKE $2 OR display_name ILIKE $2) "
        "ORDER BY username ASC LIMIT 10",
        {std::to_string(ctx.userId), searchPattern});

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue user;
        user["id"] = row.getInt("id");
        user["username"] = row.get("username");
        user["display_name"] = row.getAsJson("display_name");
        user["avatar_path"] = row.getAsJson("avatar_path");
        results.push_back(std::move(user));
    }

    ctx.respond(HttpResponse::ok(results.dump()));
}

// ─── Admin user list ─────────────────────────────────────────

void UserController::listUsers(RequestContext& ctx) {
    int limit = parseLimit(ctx);

    std::string search = ctx.queryParam("search");
    std::string cursorCreatedAt = ctx.queryParam("cursor_created_at");
    std::string cursorId = ctx.queryParam("cursor_id");

    bool hasCursor = !cursorCreatedAt.empty() && !cursorId.empty();
    bool hasSearch = !search.empty();

    std::vector<std::string> conditions;
    std::vector<std::string> params;
    int paramIndex = 1;

    if (hasSearch) {
        std::string searchPattern = "%" + search + "%";
        std::string pi = std::to_string(paramIndex++);
        conditions.push_back("(username ILIKE $" + pi + " OR display_name ILIKE $" + pi + ")");
        params.push_back(searchPattern);
    }

    if (hasCursor) {
        if (!StringUtil::toInt(cursorId)) {
            ctx.respond(HttpResponse::badRequest("Invalid cursor_id"));
            return;
        }
        std::string pi1 = std::to_string(paramIndex++);
        std::string pi2 = std::to_string(paramIndex++);
        conditions.push_back("(created_at, id) < ($" + pi1 + "::timestamptz, $" + pi2 + "::int)");
        params.push_back(cursorCreatedAt);
        params.push_back(cursorId);
    }

    std::string sql = "SELECT * FROM users";
    if (!conditions.empty()) {
        sql += " WHERE ";
        for (size_t i = 0; i < conditions.size(); i++) {
            if (i > 0) sql += " AND ";
            sql += conditions[i];
        }
    }
    sql += " ORDER BY created_at DESC, id DESC LIMIT $" + std::to_string(paramIndex);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    auto result = buildPaginatedResponse(rows, limit);

    JsonValue items = JsonValue::array();
    for (const auto& row : rows) {
        items.push_back(fullUserToJson(row));
    }
    result["items"] = std::move(items);

    ctx.respond(HttpResponse::ok(result.dump()));
}

void UserController::updateUser(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Request body must be JSON"));
        return;
    }

    const auto& body = *ctx.parsedBody;
    UpdateBuilder b;

    if (!validateAndAddField(ctx, body, "role", false, b, 0, {"admin", "member"})) return;
    if (!validateAndAddField(ctx, body, "display_name", true, b,
                             constants::MAX_DISPLAY_NAME_LENGTH)) return;
    if (!validateAndAddField(ctx, body, "bio", true, b)) return;

    if (b.setClauses.empty()) {
        ctx.respond(HttpResponse::badRequest("No valid fields to update"));
        return;
    }

    // Prevent self-demotion
    if (body.contains("role") && body["role"].is_string() &&
        body["role"].get<std::string>() != "admin" && *id == ctx.userId) {
        ctx.respond(HttpResponse::badRequest("Cannot change your own role"));
        return;
    }

    std::string sql = "UPDATE users SET ";
    for (size_t i = 0; i < b.setClauses.size(); i++) {
        if (i > 0) sql += ", ";
        sql += b.setClauses[i];
    }
    sql += " WHERE id = $" + std::to_string(b.paramIndex) + " RETURNING *";
    b.params.push_back(std::to_string(*id));

    auto rows = db_.query(sql, b.params);
    if (rows.empty()) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }

    Logger::debug("http", "Admin updated user",
                  {{"request_id", ctx.requestId}, {"target_user_id", *id}});

    ctx.respond(HttpResponse::ok(fullUserToJson(rows[0]).dump()));
}

void UserController::deleteUser(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (*id == ctx.userId) {
        ctx.respond(HttpResponse::badRequest("Cannot delete your own account"));
        return;
    }

    // The DELETE cascades to the user's file rows; note what they have on disk first
    // (originals, derived files, chunk dirs, avatar: E4) to unlink once the rows are gone.
    FileService::DerivedFiles derived;
    if (fileService_) derived = fileService_->derivedFilesOwnedBy(*id);

    auto rows = db_.query("DELETE FROM users WHERE id = $1 RETURNING id",
                          {std::to_string(*id)});
    if (rows.empty()) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }
    if (fileService_) fileService_->removeDerivedFiles(derived);

    Logger::debug("http", "Admin deleted user",
                  {{"request_id", ctx.requestId}, {"target_user_id", *id}});

    ctx.respond(HttpResponse::noContent());
}

} // namespace forge
