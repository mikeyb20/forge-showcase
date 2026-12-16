#include "TodoController.h"
#include "../services/TodoService.h"
#include "../util/Pending.h"

namespace forge {

TodoController::TodoController(TodoService& service) : service_(service) {}

namespace {

void respondWrite(RequestContext& ctx, const SvcResult<TodoWriteResult>& result, bool create) {
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    const auto& w = result.value();
    if (w.queued) {
        ctx.respond(HttpResponse::accepted(w.body.dump()));
    } else {
        ctx.respond(create ? HttpResponse::created(w.body.dump()) : HttpResponse::ok(w.body.dump()));
    }
}

} // namespace

void TodoController::list(RequestContext& ctx) {
    TodoListQuery q;
    q.status = ctx.queryParam("status", "open");
    q.cursor = ctx.queryParam("cursor");
    q.limit = parseLimit(ctx);
    if (!validateMaxLength(ctx, q.status, "status", 16)) return;
    auto result = service_.list(ctx.userId, q);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    // Item 27: the automation list is still being fetched from GitHub; ask again shortly.
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void TodoController::add(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto text = requireBodyString(ctx, "text");
    if (!text) return;
    const JsonValue& body = *ctx.parsedBody;
    bool once = false;
    if (body.contains("once") && !body["once"].is_null()) {
        if (!body["once"].is_boolean()) {
            ctx.respond(HttpResponse::badRequest("once must be true or false"));
            return;
        }
        once = body["once"].get<bool>();
    }
    respondWrite(ctx, service_.add(ctx.userId, *text, once), true);
}

void TodoController::done(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    respondWrite(ctx, service_.done(ctx.userId, *id), false);
}

void TodoController::drop(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    respondWrite(ctx, service_.drop(ctx.userId, *id), false);
}

void TodoController::restore(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    respondWrite(ctx, service_.restore(ctx.userId, *id), false);
}

void TodoController::undone(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    respondWrite(ctx, service_.undone(ctx.userId, *id), false);
}

void TodoController::schedule(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    if (!requireJsonBody(ctx)) return;
    TodoSlot slot;
    for (auto [key, out] : {std::pair<const char*, std::string*>{"date", &slot.date},
                            {"start", &slot.start}, {"end", &slot.end}}) {
        auto v = requireBodyString(ctx, key);
        if (!v) return;
        if (!validateMaxLength(ctx, *v, key, 10)) return;
        *out = *v;
    }
    respondWrite(ctx, service_.schedule(ctx.userId, *id, slot), false);
}

void TodoController::unschedule(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    respondWrite(ctx, service_.unschedule(ctx.userId, *id), false);
}

void TodoController::job(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    if (!validateMaxLength(ctx, *id, "id", 64)) return;
    auto result = service_.job(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (!result.value()) {
        ctx.respond(HttpResponse::accepted(
            JsonValue{{"pending", true}, {"poll_after_ms", 200}}.dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value()->dump()));
}

} // namespace forge
