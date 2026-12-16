#include "NoteController.h"
#include "../services/NoteService.h"

namespace forge {

NoteController::NoteController(NoteService& noteService) : noteService_(noteService) {}

void NoteController::create(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    // API token (inbox:write): state forced to inbox, source to token:{name},
    // project_id ignored (Forge Hub AC-38).
    JsonValue body = *ctx.parsedBody;
    std::string serverSource;
    if (ctx.tokenId != 0) {
        if (body.is_object()) {
            body["state"] = "inbox";
            body.erase("project_id");
            body.erase("source");
        }
        serverSource = "token:" + ctx.tokenName;
    }
    auto result = noteService_.createNote(ctx.userId, body, serverSource);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

bool readNoteListFilter(RequestContext& ctx, NoteListFilter& filter) {
    filter.kind = ctx.queryParam("kind");
    filter.state = ctx.queryParam("state");
    filter.tags = ctx.queryParamAll("tag");
    const std::string archived = ctx.queryParam("include_archived");
    filter.includeArchived = archived == "true" || archived == "1";
    const std::string project = ctx.queryParam("project_id");
    if (!project.empty()) {
        if (project.size() > 9 ||
            project.find_first_not_of("0123456789") != std::string::npos) {
            ctx.respond(HttpResponse::badRequest("project_id must be a number"));
            return false;
        }
        filter.projectId = std::stoi(project);
    }
    return true;
}

void NoteController::list(RequestContext& ctx) {
    std::string cursor = ctx.queryParam("cursor");
    int limit = ctx.queryParamInt("limit", 20);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;

    NoteListFilter filter;
    if (!readNoteListFilter(ctx, filter)) return;

    auto result = noteService_.listNotes(ctx.userId, cursor, limit, filter);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NoteController::inboxCount(RequestContext& ctx) {
    auto result = noteService_.inboxCount(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NoteController::listTags(RequestContext& ctx) {
    int limit = ctx.queryParamInt("limit", 50);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;
    auto result = noteService_.listTags(ctx.userId, ctx.queryParam("cursor"), limit);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NoteController::get(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = noteService_.getNote(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NoteController::update(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = noteService_.updateNote(ctx.userId, *id, *ctx.parsedBody);
    if (result.isErr() && result.error().code == ErrorCode::Conflict) {
        // E14: someone else saved first. Send the note as it is now, so the client can
        // offer "Keep mine" (save again on this updated_at) or "Load theirs".
        auto current = noteService_.getNote(ctx.userId, *id);
        if (current.isErr()) {
            ctx.respond(mapServiceError(current.error()));
            return;
        }
        JsonValue body;
        body["error"] = result.error().message;
        body["error_code"] = "note_conflict";
        body["note"] = current.value();
        auto response = HttpResponse::conflict(result.error().message);
        response.setBody(body.dump());
        ctx.respond(std::move(response));
        return;
    }
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NoteController::remove(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = noteService_.deleteNote(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

} // namespace forge
