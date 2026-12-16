#include "DashboardController.h"
#include "../core/HttpResponse.h"
#include "../core/Middleware.h"
#include "../services/AutomationStateService.h"
#include "../services/DashboardService.h"
#include "../services/ExchangeRateService.h"
#include "../services/RSSService.h"
#include "../services/SystemStatsService.h"
#include "../services/WeatherService.h"
#include "../util/Constants.h"
#include "../util/Json.h"
#include "../util/Pending.h"

namespace forge {

DashboardController::DashboardController(DashboardService& dashboardService,
                                         WeatherService* weatherService,
                                         RSSService* rssService,
                                         SystemStatsService* statsService,
                                         ExchangeRateService* fxService,
                                         AutomationStateService* automationState)
    : dashboardService_(dashboardService), weatherService_(weatherService),
      rssService_(rssService), statsService_(statsService), fxService_(fxService),
      automationState_(automationState) {}

// ─── Widgets ──────────────────────────────────────────────────

void DashboardController::getWidgets(RequestContext& ctx) {
    auto result = dashboardService_.getWidgets(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void DashboardController::saveWidgets(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto result = dashboardService_.saveWidgets(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// ─── Weather ──────────────────────────────────────────────────

// A lookup the background worker is still doing (item 18): kPendingBody, util/Pending.h.
static constexpr const char* kPending = kPendingBody;

void DashboardController::getWeather(RequestContext& ctx) {
    std::string location = ctx.queryParam("location");
    std::string units = ctx.queryParam("units", "metric");

    if (location.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing required 'location' query parameter"));
        return;
    }

    if (!weatherService_) {
        ctx.respond(HttpResponse::serviceUnavailable("Weather service not available"));
        return;
    }

    // Item 18: cache only; the upstream lookup runs on the background worker. Nothing
    // cached yet: 202 {"pending": true}, and the client asks again shortly.
    auto result = weatherService_->peek(location, units);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (!result.value()) {
        ctx.respond(HttpResponse::accepted(kPending));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value()->dump()));
}

// ─── Exchange rate ────────────────────────────────────────────

void DashboardController::getFxRate(RequestContext& ctx) {
    if (!fxService_) {
        ctx.respond(HttpResponse::serviceUnavailable("Exchange rate service not available"));
        return;
    }
    auto result = fxService_->peekRate(ctx.queryParam("series", ExchangeRateService::kDefaultSeries));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (!result.value()) {
        ctx.respond(HttpResponse::accepted(kPending));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value()->dump()));
}

// Batch (D-47): {"rates":[...]}, one entry per distinct series in request
// order; a failed series is {series, error} and does not fail the others.
// Item 18: any series not cached yet makes it 202 {"pending": true}.
void DashboardController::getFxRates(RequestContext& ctx) {
    if (!fxService_) {
        ctx.respond(HttpResponse::serviceUnavailable("Exchange rate service not available"));
        return;
    }
    auto list = ExchangeRateService::parseSeriesList(ctx.queryParam("series", ""));
    if (list.isErr()) {
        ctx.respond(mapServiceError(list.error()));
        return;
    }
    bool pending = false;
    JsonValue out = JsonValue::object();
    out["rates"] = fxService_->peekRates(list.value(), pending);
    if (pending) {
        ctx.respond(HttpResponse::accepted(kPending));
        return;
    }
    ctx.respond(HttpResponse::ok(out.dump()));
}

// ─── Automation state (owner only) ────────────────────────────

// Off (automation_repo empty or invalid): the same 503 for everyone, so the
// answer says nothing about whose data it would be.
static constexpr const char* kAutomationOff =
    "Automation repo not set: set automation_repo and automation_owner_username in server.conf";

void DashboardController::getFocusProjects(RequestContext& ctx) {
    if (!automationState_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable(kAutomationOff)));
        return;
    }
    auto result = automationState_->getFocusProjects(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    // Item 27: first read since start, the worker is still fetching from GitHub.
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// ─── RSS ──────────────────────────────────────────────────────

void DashboardController::addRSSFeed(RequestContext& ctx) {
    if (!rssService_) {
        ctx.respond(HttpResponse::serviceUnavailable("RSS service not available"));
        return;
    }

    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }

    const auto& body = *ctx.parsedBody;
    if (!body.contains("url") || !body["url"].is_string()) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid 'url' field"));
        return;
    }

    std::string url = body["url"].get<std::string>();
    if (!validateMaxLength(ctx, url, "url", constants::MAX_URL_LENGTH)) return;

    auto result = rssService_->addFeed(ctx.userId, url);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    // Item 26: the feed is fetched on the background worker; ask again with the same URL.
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }

    ctx.respond(HttpResponse::created(result.value().dump()));
}

void DashboardController::getRSSFeeds(RequestContext& ctx) {
    if (!rssService_) {
        ctx.respond(HttpResponse::serviceUnavailable("RSS service not available"));
        return;
    }

    auto result = rssService_->getFeeds(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    JsonValue response = JsonValue::object();
    response["feeds"] = result.value();
    ctx.respond(HttpResponse::ok(response.dump()));
}

void DashboardController::removeRSSFeed(RequestContext& ctx) {
    if (!rssService_) {
        ctx.respond(HttpResponse::serviceUnavailable("RSS service not available"));
        return;
    }

    auto feedId = parsePathInt(ctx, "id");
    if (!feedId) return;

    auto result = rssService_->removeFeed(ctx.userId, *feedId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    ctx.respond(HttpResponse::noContent());
}

// ─── Stats ────────────────────────────────────────────────────

void DashboardController::getStats(RequestContext& ctx) {
    if (!statsService_) {
        ctx.respond(HttpResponse::serviceUnavailable("Stats service not available"));
        return;
    }

    auto snap = statsService_->collect();
    JsonValue result = SystemStatsService::toJson(snap);
    auto lastBackup = statsService_->lastBackupAt();
    result["last_backup_at"] = lastBackup ? JsonValue(*lastBackup) : JsonValue(nullptr);

    std::string historyParam = ctx.queryParam("history");
    if (historyParam == "true") {
        JsonValue histArr = JsonValue::array();
        for (const auto& h : statsService_->history()) {
            histArr.push_back(SystemStatsService::toJson(h));
        }
        result["history"] = std::move(histArr);
    }

    ctx.respond(HttpResponse::ok(result.dump()));
}

// ─── Admin Config ─────────────────────────────────────────────

void DashboardController::getConfig(RequestContext& ctx) {
    auto result = dashboardService_.getConfig();
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void DashboardController::updateConfig(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto result = dashboardService_.updateConfig(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
