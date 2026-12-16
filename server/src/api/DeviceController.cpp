#include "DeviceController.h"
#include "../core/Connection.h"
#include "../core/HttpResponse.h"
#include "../core/Middleware.h"
#include "../db/SqlTime.h"
#include "../util/Json.h"
#include "../util/Logger.h"

#include <string>

namespace forge {

namespace {

bool isValidProvider(const std::string& p) {
    return p == "expo" || p == "fcm" || p == "apns";
}

bool isValidPlatform(const std::string& p) {
    return p == "android" || p == "ios";
}

std::string truncate(const std::string& s, size_t n) {
    return s.size() <= n ? s : s.substr(0, n);
}

} // namespace

DeviceController::DeviceController(Database& db) : db_(db) {}

void DeviceController::registerDevice(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing request body"));
        return;
    }

    const auto& body = *ctx.parsedBody;

    std::string token    = body.value("token", std::string());
    std::string provider = body.value("provider", std::string());
    std::string platform = body.value("platform", std::string());

    if (token.empty() || token.size() > 255) {
        ctx.respond(HttpResponse::badRequest("Invalid token"));
        return;
    }
    if (!isValidProvider(provider)) {
        ctx.respond(HttpResponse::badRequest("Invalid provider"));
        return;
    }
    if (!isValidPlatform(platform)) {
        ctx.respond(HttpResponse::badRequest("Invalid platform"));
        return;
    }

    auto rows = db_.query(
        "INSERT INTO device_tokens (user_id, token, provider, platform) "
        "VALUES ($1, $2, $3, $4) "
        "ON CONFLICT (user_id, token) DO UPDATE SET "
        "  provider = EXCLUDED.provider, platform = EXCLUDED.platform "
        "RETURNING id, created_at",
        {std::to_string(ctx.userId), token, provider, platform});

    if (rows.empty()) {
        ctx.respond(HttpResponse::serverError("Failed to register device"));
        return;
    }

    JsonValue result;
    result["id"] = rows[0].getInt("id");
    result["created_at"] = pgToIso(rows[0].get("created_at"));

    Logger::info("push", "Device registered",
                 {{"request_id", ctx.requestId},
                  {"user_id", ctx.userId},
                  {"provider", provider},
                  {"platform", platform},
                  {"token_prefix", truncate(token, 12)}});

    ctx.respond(HttpResponse::created(result.dump()));
}

void DeviceController::unregister(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing request body"));
        return;
    }

    std::string token = ctx.parsedBody->value("token", std::string());
    if (token.empty()) {
        ctx.respond(HttpResponse::badRequest("Invalid token"));
        return;
    }

    int affected = db_.execute(
        "DELETE FROM device_tokens WHERE user_id = $1 AND token = $2",
        {std::to_string(ctx.userId), token});

    if (affected == 0) {
        ctx.respond(HttpResponse::notFound("Device token not found"));
        return;
    }

    Logger::info("push", "Device unregistered",
                 {{"request_id", ctx.requestId},
                  {"user_id", ctx.userId},
                  {"token_prefix", truncate(token, 12)}});

    ctx.respond(HttpResponse::noContent());
}

} // namespace forge
