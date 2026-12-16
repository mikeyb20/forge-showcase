#include "EventController.h"
#include "../services/EventService.h"

namespace forge {

EventController::EventController(EventService& eventService) : eventService_(eventService) {}

void EventController::create(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto result = eventService_.createEvent(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void EventController::list(RequestContext& ctx) {
    std::string cursor = ctx.queryParam("cursor");
    int limit = ctx.queryParamInt("limit", 50);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;

    auto result = eventService_.listEvents(ctx.userId, cursor, limit);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void EventController::get(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = eventService_.getEvent(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void EventController::update(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = eventService_.updateEvent(ctx.userId, *id, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void EventController::remove(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = eventService_.deleteEvent(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

void EventController::instances(RequestContext& ctx) {
    std::string from = ctx.queryParam("from");
    std::string to = ctx.queryParam("to");
    if (from.empty() || to.empty()) {
        ctx.respond(HttpResponse::badRequest("from and to are required"));
        return;
    }
    int limit = ctx.queryParamInt("limit", 200);
    if (limit < 1) limit = 1;
    if (limit > 1000) limit = 1000;

    auto result = eventService_.listInstances(ctx.userId, from, to, limit);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
