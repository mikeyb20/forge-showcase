#include "InviteController.h"
#include "../core/Connection.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../core/Middleware.h"
#include "../db/SqlTime.h"
#include "../util/Constants.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

namespace forge {

static constexpr const char* INVITE_BASE_SELECT =
    "SELECT ic.id, ic.code, ic.created_by, ic.used_by, ic.created_at, ic.expires_at, "
    "u.username AS created_by_name, u2.username AS used_by_name "
    "FROM invite_codes ic "
    "LEFT JOIN users u ON ic.created_by = u.id "
    "LEFT JOIN users u2 ON ic.used_by = u2.id ";

InviteController::InviteController(Database& db, std::string serverName)
    : db_(db), serverName_(std::move(serverName)) {}

void InviteController::create(RequestContext& ctx) {
    int expiresInHours = constants::DEFAULT_INVITE_EXPIRY_HOURS;

    if (ctx.parsedBody && ctx.parsedBody->contains("expires_in_hours") &&
        (*ctx.parsedBody)["expires_in_hours"].is_number_integer()) {
        expiresInHours = (*ctx.parsedBody)["expires_in_hours"].get<int>();
        if (expiresInHours <= 0 || expiresInHours > constants::MAX_SHARE_EXPIRY_HOURS) {
            expiresInHours = constants::DEFAULT_INVITE_EXPIRY_HOURS;
        }
    }

    std::string code = Crypto::randomHex(16); // 32-char hex string

    auto row = db_.queryOne(
        "INSERT INTO invite_codes (code, created_by, expires_at) "
        "VALUES ($1, $2, NOW() + ($3::int * INTERVAL '1 hour')) RETURNING id, code, created_at, expires_at",
        {code, std::to_string(ctx.userId), std::to_string(expiresInHours)});

    if (!row) {
        ctx.respond(HttpResponse::serverError("Failed to create invite code"));
        return;
    }

    JsonValue result;
    result["id"] = row->getInt("id");
    result["code"] = row->get("code");
    result["created_at"] = pgToIso(row->get("created_at"));
    result["expires_at"] = pgToIso(row->get("expires_at"));

    Logger::info("auth", "Invite created",
                 {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});

    ctx.respond(HttpResponse::created(result.dump()));
}

void InviteController::list(RequestContext& ctx) {
    int limit = parseLimit(ctx);

    std::string cursorCreatedAt = ctx.queryParam("cursor_created_at");
    std::string cursorId = ctx.queryParam("cursor_id");

    std::vector<Row> rows;
    if (!cursorCreatedAt.empty() && !cursorId.empty()) {
        if (!StringUtil::toInt(cursorId)) {
            ctx.respond(HttpResponse::badRequest("Invalid cursor_id"));
            return;
        }
        rows = db_.query(
            std::string(INVITE_BASE_SELECT) +
            "WHERE (ic.created_at, ic.id) < ($1::timestamptz, $2::int) "
            "ORDER BY ic.created_at DESC, ic.id DESC "
            "LIMIT $3",
            {cursorCreatedAt, cursorId, std::to_string(limit + 1)});
    } else {
        rows = db_.query(
            std::string(INVITE_BASE_SELECT) +
            "ORDER BY ic.created_at DESC, ic.id DESC "
            "LIMIT $1",
            {std::to_string(limit + 1)});
    }

    auto result = buildPaginatedResponse(rows, limit);

    JsonValue items = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue invite;
        invite["id"] = row.getInt("id");
        invite["code"] = row.get("code");
        invite["created_by"] = row.getInt("created_by");
        invite["created_by_name"] = row.getAsJson("created_by_name");
        invite["used_by"] = row.getIntAsJson("used_by");
        invite["used_by_name"] = row.getAsJson("used_by_name");
        invite["created_at"] = pgToIso(row.get("created_at"));
        invite["expires_at"] = pgToIso(row.get("expires_at"));
        items.push_back(std::move(invite));
    }
    result["items"] = std::move(items);

    ctx.respond(HttpResponse::ok(result.dump()));
}

void InviteController::remove(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    std::string inviteId = std::to_string(*id);

    // Check if invite exists and is unused
    auto row = db_.queryOne(
        "SELECT id, used_by FROM invite_codes WHERE id = $1", {inviteId});

    if (!row) {
        ctx.respond(HttpResponse::notFound("Invite not found"));
        return;
    }

    if (!row->isNull("used_by")) {
        Logger::debug("auth", "Invite delete rejected: already used",
                      {{"request_id", ctx.requestId}, {"invite_id", inviteId}});
        ctx.respond(HttpResponse::badRequest("Cannot delete a used invite code"));
        return;
    }

    int affected = db_.execute("DELETE FROM invite_codes WHERE id = $1 AND used_by IS NULL", {inviteId});
    if (affected == 0) {
        ctx.respond(HttpResponse::notFound("Invite not found or already used"));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

void InviteController::validate(RequestContext& ctx) {
    std::string code = ctx.queryParam("code");
    if (code.empty()) {
        ctx.respond(HttpResponse::badRequest("code required"));
        return;
    }
    if (code.size() > 64) {
        ctx.respond(HttpResponse::badRequest("code too long"));
        return;
    }

    auto row = db_.queryOne(
        "SELECT id, used_by, expires_at, "
        "  (used_by IS NOT NULL) AS is_used, "
        "  (expires_at IS NOT NULL AND expires_at <= NOW()) AS is_expired "
        "FROM invite_codes WHERE code = $1",
        {code});

    if (!row) {
        Logger::debug("auth", "Invite validate: unknown code",
                      {{"request_id", ctx.requestId}});
        ctx.respond(HttpResponse::notFound("Invite not found"));
        return;
    }

    if (row->getBool("is_used")) {
        JsonValue body;
        body["valid"] = false;
        body["reason"] = "used";
        ctx.respond(HttpResponse::ok(body.dump()));
        return;
    }

    if (row->getBool("is_expired")) {
        JsonValue body;
        body["valid"] = false;
        body["reason"] = "expired";
        ctx.respond(HttpResponse::ok(body.dump()));
        return;
    }

    JsonValue body;
    body["valid"] = true;
    body["server_name"] = serverName_;
    body["expires_at"] = pgToIsoJson(*row, "expires_at");
    ctx.respond(HttpResponse::ok(body.dump()));
}

} // namespace forge
