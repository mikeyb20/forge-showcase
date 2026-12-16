// UserController: two-step login and "sign out every session" (public-Forge L3).
// Kept apart from UserController.cpp, which is already long.

#include "UserController.h"
#include "ActivityController.h"
#include "../core/Connection.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../util/CookieUtil.h"
#include "../util/Logger.h"

namespace forge {

namespace {

JsonValue codesJson(const std::vector<std::string>& codes) {
    JsonValue body;
    body["recovery_codes"] = codes;
    return body;
}

std::string clientIpOf(const RequestContext& ctx) {
    return ctx.clientIp.empty() ? ctx.connection.clientIp : ctx.clientIp;
}

} // namespace

// ─── Login, step 2 ───────────────────────────────────────────

void UserController::loginTwoStep(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"two_step_token", "code"})) return;
    const auto& body = *ctx.parsedBody;
    auto result = authService_.completeTwoStep(body["two_step_token"].get<std::string>(),
                                               body["code"].get<std::string>(),
                                               clientIpOf(ctx));
    if (!result) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    auto authResult = result.takeValue();
    int userId = authResult.user["id"].get<int>();
    if (activityController_) {
        activityController_->logActivity(userId, "user.login", "user", userId);
    }
    respondWithTokens(ctx, authResult);
}

// ─── My two-step settings ────────────────────────────────────

void UserController::twoStepStatus(RequestContext& ctx) {
    auto status = authService_.twoStep().status(ctx.userId);
    if (!status) {
        ctx.respond(mapServiceError(status.error()));
        return;
    }
    JsonValue body;
    body["enabled"] = status.value().enabled;
    body["setup_pending"] = status.value().setupPending;
    body["recovery_codes_left"] = status.value().recoveryCodesLeft;
    ctx.respond(HttpResponse::ok(body.dump()));
}

void UserController::twoStepSetup(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"password"})) return;
    withConfirmedPassword(ctx, (*ctx.parsedBody)["password"].get<std::string>(),
                          [this](RequestContext& c) { twoStepSetupConfirmed(c); });
}

void UserController::twoStepSetupConfirmed(RequestContext& ctx) {
    auto user = db_.queryOne("SELECT username FROM users WHERE id = $1",
                             {std::to_string(ctx.userId)});
    if (!user) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }
    auto setup = authService_.twoStep().beginSetup(ctx.userId, user->get("username"));
    if (!setup) {
        ctx.respond(mapServiceError(setup.error()));
        return;
    }
    JsonValue body;
    body["secret"] = setup.value().secret;
    body["otpauth_uri"] = setup.value().otpauthUri;
    auto response = HttpResponse::ok(body.dump());
    response.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(response));
}

void UserController::twoStepEnable(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"code"})) return;
    auto codes = authService_.twoStep().enable(ctx.userId, (*ctx.parsedBody)["code"].get<std::string>());
    if (!codes) {
        ctx.respond(mapServiceError(codes.error()));
        return;
    }
    if (activityController_) {
        activityController_->logActivity(ctx.userId, "user.two_step_on", "user", ctx.userId);
    }
    auto response = HttpResponse::ok(codesJson(codes.value()).dump());
    response.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(response));
}

void UserController::twoStepDisable(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"password", "code"})) return;
    withConfirmedPassword(ctx, (*ctx.parsedBody)["password"].get<std::string>(),
                          [this](RequestContext& c) { twoStepDisableConfirmed(c); });
}

void UserController::twoStepDisableConfirmed(RequestContext& ctx) {
    const auto& body = *ctx.parsedBody;
    auto ok = authService_.twoStep().verify(ctx.userId, body["code"].get<std::string>());
    if (!ok) {
        ctx.respond(mapServiceError(ok.error()));
        return;
    }
    if (!ok.value()) {
        ctx.respond(HttpResponse::badRequest("That code is not right"));
        return;
    }
    auto reset = authService_.twoStep().resetUser(ctx.userId);
    if (!reset) {
        ctx.respond(mapServiceError(reset.error()));
        return;
    }
    if (activityController_) {
        activityController_->logActivity(ctx.userId, "user.two_step_off", "user", ctx.userId);
    }
    JsonValue resp;
    resp["message"] = "Two-step login turned off";
    ctx.respond(HttpResponse::ok(resp.dump()));
}

void UserController::withPasswordAndTwoStep(RequestContext& ctx,
                                           std::function<void(RequestContext&)> then) {
    if (!requireJsonFields(ctx, {"password", "code"})) return;
    if (!authService_.twoStep().isEnabled(ctx.userId)) {
        ctx.respond(HttpResponse::forbidden("Turn on two-step login first"));
        return;
    }
    withConfirmedPassword(
        ctx, (*ctx.parsedBody)["password"].get<std::string>(),
        [this, then = std::move(then)](RequestContext& c) {
            auto ok = authService_.twoStep().verify(c.userId, (*c.parsedBody)["code"].get<std::string>());
            if (!ok) {
                c.respond(mapServiceError(ok.error()));
                return;
            }
            if (!ok.value()) {
                c.respond(HttpResponse::badRequest("That code is not right"));
                return;
            }
            then(c);
        });
}

void UserController::twoStepRecoveryCodes(RequestContext& ctx) {
    if (!requireJsonFields(ctx, {"code"})) return;
    auto ok = authService_.twoStep().verify(ctx.userId, (*ctx.parsedBody)["code"].get<std::string>());
    if (!ok) {
        ctx.respond(mapServiceError(ok.error()));
        return;
    }
    if (!ok.value()) {
        ctx.respond(HttpResponse::badRequest("That code is not right"));
        return;
    }
    auto codes = authService_.twoStep().regenerateRecoveryCodes(ctx.userId);
    if (!codes) {
        ctx.respond(mapServiceError(codes.error()));
        return;
    }
    auto response = HttpResponse::ok(codesJson(codes.value()).dump());
    response.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(response));
}

// ─── Admin: reset a user's two-step (lost phone and codes) ──

void UserController::adminResetTwoStep(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    auto reset = authService_.twoStep().resetUser(*id);
    if (!reset) {
        ctx.respond(mapServiceError(reset.error()));
        return;
    }
    // Whoever holds the old sessions shouldn't keep them past a reset.
    authService_.revokeAllSessions(*id);
    Logger::warn("auth", "Admin reset two-step login",
                 {{"request_id", ctx.requestId}, {"admin_id", ctx.userId}, {"target_user_id", *id}});
    if (activityController_) {
        activityController_->logActivity(ctx.userId, "admin.two_step_reset", "user", *id);
    }
    ctx.respond(HttpResponse::noContent());
}

// ─── Sign out every session ──────────────────────────────────

void UserController::revokeMySessions(RequestContext& ctx) {
    int n = authService_.revokeAllSessions(ctx.userId);
    JsonValue body;
    body["sessions_ended"] = n;
    auto response = HttpResponse::ok(body.dump());
    response.setHeader("Set-Cookie", CookieUtil::clearRefreshCookie(
        CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

void UserController::adminRevokeUserSessions(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    if (!db_.queryOne("SELECT id FROM users WHERE id = $1", {std::to_string(*id)})) {
        ctx.respond(HttpResponse::notFound("User not found"));
        return;
    }
    int n = authService_.revokeAllSessions(*id);
    Logger::warn("auth", "Admin signed out a user's sessions",
                 {{"request_id", ctx.requestId}, {"admin_id", ctx.userId}, {"target_user_id", *id}});
    JsonValue body;
    body["sessions_ended"] = n;
    ctx.respond(HttpResponse::ok(body.dump()));
}

void UserController::adminRevokeAllSessions(RequestContext& ctx) {
    int n = authService_.revokeAllSessions(0);
    Logger::warn("auth", "Admin signed out every session",
                 {{"request_id", ctx.requestId}, {"admin_id", ctx.userId}});
    JsonValue body;
    body["sessions_ended"] = n;
    auto response = HttpResponse::ok(body.dump());
    response.setHeader("Set-Cookie", CookieUtil::clearRefreshCookie(
        CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(response));
}

} // namespace forge
