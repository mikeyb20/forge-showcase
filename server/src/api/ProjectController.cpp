#include "ProjectController.h"
#include "../core/HttpParser.h"
#include "../core/Middleware.h"
#include "../services/GitHubService.h"
#include "../services/ProjectActivityService.h"
#include "../util/Pending.h"
#include "../services/ProjectService.h"
#include "../services/SearchService.h"
#include "NoteController.h"
#include "../util/Constants.h"
#include "../util/FileUtil.h"
#include "../util/Logger.h"

#include <filesystem>
#include <fstream>

namespace forge {

ProjectController::ProjectController(ProjectService& projectService,
                                     GitHubService* githubService,
                                     SearchService* searchService)
    : projectService_(projectService),
      githubService_(githubService),
      searchService_(searchService) {}

// ─── CRUD ────────────────────────────────────────────────────

void ProjectController::create(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }

    const auto& body = *ctx.parsedBody;
    if (body.contains("title") && body["title"].is_string()) {
        if (!validateMaxLength(ctx, body["title"].get<std::string>(), "title", constants::MAX_EVENT_TITLE_LENGTH)) return;
    }
    if (body.contains("description_md") && body["description_md"].is_string()) {
        if (!validateMaxLength(ctx, body["description_md"].get<std::string>(), "description_md", constants::MAX_PROJECT_DESCRIPTION_LENGTH)) return;
    }
    if (body.contains("github_url") && body["github_url"].is_string()) {
        if (!validateMaxLength(ctx, body["github_url"].get<std::string>(), "github_url", constants::MAX_URL_LENGTH)) return;
    }
    if (body.contains("demo_url") && body["demo_url"].is_string()) {
        if (!validateMaxLength(ctx, body["demo_url"].get<std::string>(), "demo_url", constants::MAX_URL_LENGTH)) return;
    }

    auto result = projectService_.createProject(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void ProjectController::list(RequestContext& ctx) {
    std::string cursor = ctx.queryParam("cursor");
    int limit = ctx.queryParamInt("limit", 20);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;
    std::string tag = ctx.queryParam("tag");
    int ownerFilter = ctx.queryParamInt("owner_id", 0);
    bool featuredOnly = ctx.queryParam("featured") == "true";

    auto result = projectService_.listProjects(ctx.userId, cursor, limit, tag, ownerFilter, featuredOnly);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ProjectController::get(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = projectService_.getProject(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ProjectController::update(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }

    const auto& body = *ctx.parsedBody;
    if (body.contains("title") && body["title"].is_string()) {
        if (!validateMaxLength(ctx, body["title"].get<std::string>(), "title", constants::MAX_EVENT_TITLE_LENGTH)) return;
    }
    if (body.contains("description_md") && body["description_md"].is_string()) {
        if (!validateMaxLength(ctx, body["description_md"].get<std::string>(), "description_md", constants::MAX_PROJECT_DESCRIPTION_LENGTH)) return;
    }
    if (body.contains("github_url") && body["github_url"].is_string()) {
        if (!validateMaxLength(ctx, body["github_url"].get<std::string>(), "github_url", constants::MAX_URL_LENGTH)) return;
    }
    if (body.contains("demo_url") && body["demo_url"].is_string()) {
        if (!validateMaxLength(ctx, body["demo_url"].get<std::string>(), "demo_url", constants::MAX_URL_LENGTH)) return;
    }

    auto result = projectService_.updateProject(ctx.userId, *id, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ProjectController::remove(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = projectService_.deleteProject(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

// ─── File Attachments ────────────────────────────────────────

void ProjectController::attachFile(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!ctx.parsedBody || !ctx.parsedBody->contains("file_id") ||
        !(*ctx.parsedBody)["file_id"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("Missing 'file_id' field"));
        return;
    }

    int fileId = (*ctx.parsedBody)["file_id"].get<int>();

    std::string fileType = "other";
    if (ctx.parsedBody->contains("file_type") && (*ctx.parsedBody)["file_type"].is_string()) {
        fileType = (*ctx.parsedBody)["file_type"].get<std::string>();
    }

    int displayOrder = 0;
    if (ctx.parsedBody->contains("display_order") && (*ctx.parsedBody)["display_order"].is_number_integer()) {
        displayOrder = (*ctx.parsedBody)["display_order"].get<int>();
    }

    auto result = projectService_.attachFile(ctx.userId, *id, fileId, fileType, displayOrder);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void ProjectController::detachFile(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto fileId = parsePathInt(ctx, "file_id");
    if (!fileId) return;

    auto result = projectService_.detachFile(ctx.userId, *id, *fileId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

// ─── Feature + Cover ─────────────────────────────────────────

void ProjectController::toggleFeatured(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = projectService_.toggleFeatured(ctx.userId, ctx.userRole, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ProjectController::setCoverImage(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!ctx.parsedBody || !ctx.parsedBody->contains("file_id") ||
        !(*ctx.parsedBody)["file_id"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("Missing 'file_id' field"));
        return;
    }

    int fileId = (*ctx.parsedBody)["file_id"].get<int>();

    auto result = projectService_.setCoverImage(ctx.userId, *id, fileId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ProjectController::getCover(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    try {
        std::string path = projectService_.getCoverImagePath(ctx.userId, *id);
        if (path.empty()) {
            ctx.respond(HttpResponse::notFound("No cover image set"));
            return;
        }

        if (!std::filesystem::exists(path) || !std::filesystem::is_regular_file(path)) {
            ctx.respond(HttpResponse::notFound("Cover image file not found"));
            return;
        }

        auto fileSize = std::filesystem::file_size(path);
        std::ifstream file(path, std::ios::binary);
        if (!file) {
            ctx.respond(HttpResponse::serverError("Failed to read cover image"));
            return;
        }

        std::string body(static_cast<size_t>(fileSize), '\0');
        file.read(body.data(), static_cast<std::streamsize>(fileSize));
        if (file.bad() || file.gcount() != static_cast<std::streamsize>(fileSize)) {
            ctx.respond(HttpResponse::serverError("Failed to read cover image"));
            return;
        }

        std::string mimeType = FileUtil::getMimeType(path);
        auto response = HttpResponse::fileContent(body, mimeType);
        response.setHeader("Cache-Control", "private, max-age=86400");  // audit S-13
        response.setHeader("Content-Security-Policy", FileUtil::kUserContentCsp);
        ctx.respond(std::move(response));
    } catch (const std::runtime_error& e) {
        std::string err = e.what();
        if (err.find("Not authorized") != std::string::npos) {
            ctx.respond(HttpResponse::forbidden(err));
        } else {
            ctx.respond(HttpResponse::notFound(err));
        }
    }
}

// ─── GitHub Integration ──────────────────────────────────────

namespace {

// 200 with the copy, 202 while the worker fetches it, else the mapped error.
void respondGithub(RequestContext& ctx, const SvcResult<JsonValue>& result) {
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace

void ProjectController::getReadme(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!githubService_) {
        ctx.respond(HttpResponse::serverError("GitHub service not available"));
        return;
    }

    auto projectResult = projectService_.getProject(ctx.userId, *id);
    if (projectResult.isErr()) {
        ctx.respond(mapServiceError(projectResult.error()));
        return;
    }

    const auto& project = projectResult.value();
    if (!project.contains("github_url") || project["github_url"].is_null() ||
        (project["github_url"].is_string() && project["github_url"].get<std::string>().empty())) {
        ctx.respond(HttpResponse::badRequest("Project has no GitHub URL"));
        return;
    }

    // Fix list 32: GitHub is asked on the background worker; a miss answers 202 pending.
    // Audit A-8: only an admin's project is fetched with the server's GitHub token.
    respondGithub(ctx, githubService_->readmeJson(project["github_url"].get<std::string>(),
                                                  projectService_.ownerIsAdmin(*id)));
}

void ProjectController::getRepoStats(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!githubService_) {
        ctx.respond(HttpResponse::serverError("GitHub service not available"));
        return;
    }

    auto projectResult = projectService_.getProject(ctx.userId, *id);
    if (projectResult.isErr()) {
        ctx.respond(mapServiceError(projectResult.error()));
        return;
    }

    const auto& project = projectResult.value();
    if (!project.contains("github_url") || project["github_url"].is_null() ||
        (project["github_url"].is_string() && project["github_url"].get<std::string>().empty())) {
        ctx.respond(HttpResponse::badRequest("Project has no GitHub URL"));
        return;
    }

    respondGithub(ctx, githubService_->repoStatsJson(project["github_url"].get<std::string>(),
                                                     projectService_.ownerIsAdmin(*id)));
}

// Item 42: the project page's "Where it's at" (commits + automation note), owner only.
void ProjectController::getActivity(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    if (!activityService_) {
        ctx.respond(HttpResponse::serviceUnavailable("Project activity not available"));
        return;
    }
    auto result = activityService_->getActivity(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// ─── Search ──────────────────────────────────────────────────

void ProjectController::search(RequestContext& ctx) {
    if (!searchService_) {
        ctx.respond(HttpResponse::serverError("Search service not available"));
        return;
    }

    std::string query = ctx.queryParam("q");
    if (query.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing search query parameter 'q'"));
        return;
    }
    if (!validateMaxLength(ctx, query, "q", constants::MAX_SEARCH_QUERY_LENGTH)) return;

    std::string type = ctx.queryParam("type");
    if (type.empty()) type = "all";
    if (ctx.tokenId != 0) type = "notes";  // API token (notes:read): notes only

    int limit = ctx.queryParamInt("limit", 20);

    // Note filters and the note cursor (hub M-12); other types ignore them.
    NoteListFilter noteFilter;
    if (!readNoteListFilter(ctx, noteFilter)) return;

    auto result = searchService_->search(ctx.userId, query, type, limit, noteFilter,
                                         ctx.queryParam("cursor"));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }

    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
