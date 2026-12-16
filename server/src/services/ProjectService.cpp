#include "ProjectService.h"
#include "../api/ActivityController.h"
#include "../db/SqlTime.h"
#include "../util/Logger.h"

#include <cctype>
#include <optional>

namespace forge {

namespace {

// Project links are rendered as <a href>, so only http(s) URLs are allowed:
// javascript:, data: and the like would run or render on click. Empty clears.
std::optional<std::string> validateProjectLink(const std::string& field,
                                               const std::string& url) {
    if (url.empty()) return std::nullopt;
    auto bad = [&] { return field + " must be an http:// or https:// URL"; };
    for (char ch : url) {
        const auto c = static_cast<unsigned char>(ch);
        if (c <= 0x20 || c == 0x7f) return bad();
    }
    std::string lower;
    lower.reserve(url.size());
    for (char ch : url) lower.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(ch))));
    size_t hostStart;
    if (lower.rfind("https://", 0) == 0) hostStart = 8;
    else if (lower.rfind("http://", 0) == 0) hostStart = 7;
    else return bad();
    if (hostStart >= url.size() || url[hostStart] == '/') return bad();
    return std::nullopt;
}

std::optional<std::string> validateProjectLinks(const JsonValue& body) {
    for (const char* field : {"github_url", "demo_url"}) {
        if (body.contains(field) && body[field].is_string()) {
            if (auto err = validateProjectLink(field, body[field].get<std::string>())) return err;
        }
    }
    return std::nullopt;
}

} // namespace

ProjectService::ProjectService(Database& db, ActivityController* activityController)
    : db_(db), tags_(db), activityController_(activityController) {}

// ─── Helpers ─────────────────────────────────────────────────

SvcResult<void> ProjectService::verifyOwnership(int userId, int projectId) {
    auto row = db_.queryOne("SELECT owner_id FROM projects WHERE id = $1",
                            {std::to_string(projectId)});
    if (!row) {
        return SvcResult<void>::err(ServiceError::notFound("Project not found"));
    }
    if (row->getInt("owner_id") != userId) {
        return SvcResult<void>::err(ServiceError::forbidden("Not authorized"));
    }
    return SvcResult<void>::ok();
}

static void addOwnerUsername(JsonValue& j, Database& db, int ownerId) {
    auto userRow = db.queryOne("SELECT username FROM users WHERE id = $1",
                               {std::to_string(ownerId)});
    if (userRow) {
        j["owner_username"] = userRow->get("username");
    }
}

JsonValue ProjectService::projectToJson(const Row& row) {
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
    j["sort_order"] = row.getInt("sort_order");
    j["is_featured"] = row.getBool("is_featured");
    j["is_public"] = row.getBool("is_public");
    j["created_at"] = pgToIso(row.get("created_at"));
    j["updated_at"] = pgToIso(row.get("updated_at"));
    // owner_username is only present when JOINed with users table
    if (row.columns.count("owner_username") != 0 && !row.isNull("owner_username")) {
        j["owner_username"] = row.get("owner_username");
    }
    return j;
}

JsonValue ProjectService::loadTags(int projectId) {
    return tags_.projectTags(projectId);
}

JsonValue ProjectService::loadFiles(int projectId) {
    auto rows = db_.query(
        "SELECT pf.id, pf.file_id, pf.file_type, pf.display_order, "
        "f.filename, f.mime_type, f.size_bytes "
        "FROM project_files pf "
        "JOIN files f ON f.id = pf.file_id "
        "WHERE pf.project_id = $1 "
        "ORDER BY pf.display_order, pf.id",
        {std::to_string(projectId)});

    JsonValue files = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue f;
        f["id"] = row.getInt("id");
        f["file_id"] = row.getInt("file_id");
        f["file_type"] = row.get("file_type");
        f["display_order"] = row.getInt("display_order");
        f["filename"] = row.get("filename");
        f["mime_type"] = row.get("mime_type");
        f["size_bytes"] = row.getInt64("size_bytes");
        files.push_back(std::move(f));
    }
    return files;
}

// Project tags go through the shared tag system (F-03). Bad entries are
// skipped, as before, so existing clients keep working.
void ProjectService::saveTags(int ownerId, int projectId, const JsonValue& tags) {
    auto names = TagService::normalize(tags, /*strict=*/false);
    if (names.isErr()) return;
    tags_.setProjectTags(ownerId, projectId, names.value());
}

bool ProjectService::isValidStatus(const std::string& status) {
    return status == "active" || status == "shipped" || status == "paused" ||
           status == "retired";
}

// Reads the optional showcase fields (area, status, sort_order) from a request
// body. Absent fields stay nullopt; an empty string clears area/status.
SvcResult<ProjectService::ShowcaseFields> ProjectService::parseShowcaseFields(const JsonValue& body) {
    ShowcaseFields f;
    if (body.contains("area") && body["area"].is_string()) {
        std::string area = body["area"].get<std::string>();
        if (area.size() > 64) {
            return SvcResult<ShowcaseFields>::err(ServiceError::badRequest("Area must be at most 64 characters"));
        }
        f.area = area;
    }
    if (body.contains("status") && body["status"].is_string()) {
        std::string status = body["status"].get<std::string>();
        if (!status.empty() && !isValidStatus(status)) {
            return SvcResult<ShowcaseFields>::err(ServiceError::badRequest(
                "Status must be one of: active, shipped, paused, retired"));
        }
        f.status = status;
    }
    if (body.contains("sort_order")) {
        if (!body["sort_order"].is_number_integer()) {
            return SvcResult<ShowcaseFields>::err(ServiceError::badRequest("sort_order must be an integer"));
        }
        auto v = body["sort_order"].get<int64_t>();
        if (v < -1000000 || v > 1000000) {
            return SvcResult<ShowcaseFields>::err(ServiceError::badRequest("sort_order out of range"));
        }
        f.sortOrder = static_cast<int>(v);
    }
    return SvcResult<ShowcaseFields>::ok(std::move(f));
}

// ─── CRUD ────────────────────────────────────────────────────

SvcResult<JsonValue> ProjectService::createProject(int userId, const JsonValue& body) {
    if (!body.contains("title") || !body["title"].is_string()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Missing 'title' field"));
    }

    std::string title = body["title"].get<std::string>();
    if (title.empty() || title.size() > 255) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Title must be 1-255 characters"));
    }
    if (auto err = validateProjectLinks(body)) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest(*err));
    }

    std::string descMd;
    if (body.contains("description_md") && body["description_md"].is_string()) {
        descMd = body["description_md"].get<std::string>();
    }

    std::string githubUrl;
    if (body.contains("github_url") && body["github_url"].is_string()) {
        githubUrl = body["github_url"].get<std::string>();
    }

    std::string demoUrl;
    if (body.contains("demo_url") && body["demo_url"].is_string()) {
        demoUrl = body["demo_url"].get<std::string>();
    }

    // Private unless asked (audit A-14): on a public domain a new project must not
    // be visible to every member by default.
    bool isPublic = false;
    if (body.contains("is_public") && body["is_public"].is_boolean()) {
        isPublic = body["is_public"].get<bool>();
    }

    auto showcase = parseShowcaseFields(body);
    if (showcase.isErr()) {
        return SvcResult<JsonValue>::err(showcase.error());
    }
    const auto& sf = showcase.value();
    // NULLIF keeps "not set" as SQL NULL rather than an empty string.
    auto row = db_.queryOne(
        "INSERT INTO projects (owner_id, title, description_md, github_url, demo_url, is_public, "
        "area, status, sort_order) "
        "VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, ''), NULLIF($8, ''), $9) "
        "RETURNING id, owner_id, title, description_md, cover_image_path, github_url, demo_url, area, status, sort_order, "
        "is_featured, is_public, created_at, updated_at",
        {std::to_string(userId), title, descMd, githubUrl, demoUrl,
         isPublic ? "true" : "false", sf.area.value_or(""), sf.status.value_or(""),
         std::to_string(sf.sortOrder.value_or(0))});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create project"));
    }

    int projectId = row->getInt("id");

    // Save tags
    if (body.contains("tags") && body["tags"].is_array()) {
        saveTags(userId, projectId, body["tags"]);
    }

    auto j = projectToJson(*row);
    addOwnerUsername(j, db_, userId);
    j["tags"] = loadTags(projectId);
    j["files"] = JsonValue::array();

    // Log activity
    if (activityController_) {
        activityController_->logActivity(userId, "project.created", "project", projectId,
                                         R"({"title":")" + title + R"("})");
    }

    return SvcResult<JsonValue>::ok(std::move(j));
}

SvcResult<JsonValue> ProjectService::listProjects(int userId, const std::string& cursor, int limit,
                                                const std::string& tag, int ownerFilter,
                                                bool featuredOnly) {
    std::string sql =
        "SELECT p.id, p.owner_id, p.title, p.description_md, p.cover_image_path, "
        "p.github_url, p.demo_url, p.area, p.status, p.sort_order, p.is_featured, p.is_public, p.created_at, p.updated_at, "
        "u.username as owner_username, "
        + TagService::projectTagsJsonSql("p.id") + " as tags_json "
        "FROM projects p "
        "JOIN users u ON u.id = p.owner_id "
        "WHERE (p.is_public = true OR p.owner_id = $1)";

    std::vector<std::string> params = {std::to_string(userId)};
    int paramIdx = 2;

    if (!tag.empty()) {
        sql += " AND " + TagService::projectHasTagSql("p.id", paramIdx);
        params.push_back(tag);
        paramIdx++;
    }

    if (ownerFilter > 0) {
        sql += " AND p.owner_id = $" + std::to_string(paramIdx);
        params.push_back(std::to_string(ownerFilter));
        paramIdx++;
    }

    if (featuredOnly) {
        sql += " AND p.is_featured = true";
    }

    // Cursor-based pagination: cursor format is "created_at,id"
    if (!cursor.empty()) {
        auto commaPos = cursor.find(',');
        if (commaPos != std::string::npos) {
            std::string cursorTs = cursor.substr(0, commaPos);
            std::string cursorId = cursor.substr(commaPos + 1);
            sql += " AND (p.created_at < $" + std::to_string(paramIdx)
                 + " OR (p.created_at = $" + std::to_string(paramIdx)
                 + " AND p.id < $" + std::to_string(paramIdx + 1) + "))";
            params.push_back(cursorTs);
            params.push_back(cursorId);
            paramIdx += 2;
        }
    }

    sql += " ORDER BY p.created_at DESC, p.id DESC LIMIT $" + std::to_string(paramIdx);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) {
        rows.pop_back();
    }

    JsonValue projects = JsonValue::array();
    for (const auto& row : rows) {
        auto j = projectToJson(row);
        // Parse tags from subquery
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

    JsonValue result;
    result["projects"] = std::move(projects);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        // Replace spaces with 'T' for URL-safe cursor (PostgreSQL accepts ISO 8601)
        std::string ts = last.get("created_at");
        for (auto& c : ts) {
            if (c == ' ') c = 'T';
        }
        result["next_cursor"] = ts + "," + std::to_string(last.getInt("id"));
    }

    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> ProjectService::getProject(int userId, int projectId) {
    auto row = db_.queryOne(
        "SELECT p.id, p.owner_id, p.title, p.description_md, p.cover_image_path, "
        "p.github_url, p.demo_url, p.area, p.status, p.sort_order, p.is_featured, p.is_public, p.created_at, p.updated_at, "
        "u.username as owner_username "
        "FROM projects p "
        "JOIN users u ON u.id = p.owner_id "
        "WHERE p.id = $1",
        {std::to_string(projectId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Project not found"));
    }

    // Visibility check
    if (!row->getBool("is_public") && row->getInt("owner_id") != userId) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not authorized"));
    }

    auto j = projectToJson(*row);
    j["tags"] = loadTags(projectId);
    j["files"] = loadFiles(projectId);

    return SvcResult<JsonValue>::ok(std::move(j));
}

bool ProjectService::ownerIsAdmin(int projectId) {
    auto row = db_.queryOne(
        "SELECT u.role FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.id = $1",
        {std::to_string(projectId)});
    return row && row->get("role") == "admin";
}

SvcResult<JsonValue> ProjectService::updateProject(int userId, int projectId, const JsonValue& body) {
    auto ownership = verifyOwnership(userId, projectId);
    if (ownership.isErr()) {
        return SvcResult<JsonValue>::err(ownership.error());
    }

    if (auto err = validateProjectLinks(body)) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest(*err));
    }

    // Build SET clauses dynamically
    std::string sql = "UPDATE projects SET updated_at = NOW()";
    std::vector<std::string> params;
    int paramIdx = 1;

    if (body.contains("title") && body["title"].is_string()) {
        std::string title = body["title"].get<std::string>();
        if (title.empty() || title.size() > 255) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Title must be 1-255 characters"));
        }
        sql += ", title = $" + std::to_string(paramIdx);
        params.push_back(title);
        paramIdx++;
    }

    if (body.contains("description_md") && body["description_md"].is_string()) {
        sql += ", description_md = $" + std::to_string(paramIdx);
        params.push_back(body["description_md"].get<std::string>());
        paramIdx++;
    }

    if (body.contains("github_url") && body["github_url"].is_string()) {
        sql += ", github_url = $" + std::to_string(paramIdx);
        params.push_back(body["github_url"].get<std::string>());
        paramIdx++;
    }

    if (body.contains("demo_url") && body["demo_url"].is_string()) {
        sql += ", demo_url = $" + std::to_string(paramIdx);
        params.push_back(body["demo_url"].get<std::string>());
        paramIdx++;
    }

    if (body.contains("is_public") && body["is_public"].is_boolean()) {
        sql += ", is_public = $" + std::to_string(paramIdx);
        params.push_back(body["is_public"].get<bool>() ? "true" : "false");
        paramIdx++;
    }

    auto showcase = parseShowcaseFields(body);
    if (showcase.isErr()) {
        return SvcResult<JsonValue>::err(showcase.error());
    }
    const auto& sf = showcase.value();
    if (sf.area) {
        sql += ", area = NULLIF($" + std::to_string(paramIdx) + ", '')";
        params.push_back(*sf.area);
        paramIdx++;
    }
    if (sf.status) {
        sql += ", status = NULLIF($" + std::to_string(paramIdx) + ", '')";
        params.push_back(*sf.status);
        paramIdx++;
    }
    if (sf.sortOrder) {
        sql += ", sort_order = $" + std::to_string(paramIdx);
        params.push_back(std::to_string(*sf.sortOrder));
        paramIdx++;
    }

    sql += " WHERE id = $" + std::to_string(paramIdx)
         + " RETURNING id, owner_id, title, description_md, cover_image_path, github_url, demo_url, area, status, sort_order, "
           "is_featured, is_public, created_at, updated_at";
    params.push_back(std::to_string(projectId));

    auto row = db_.queryOne(sql, params);
    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to update project"));
    }

    // Re-save tags if provided
    if (body.contains("tags") && body["tags"].is_array()) {
        saveTags(row->getInt("owner_id"), projectId, body["tags"]);
    }

    auto j = projectToJson(*row);
    addOwnerUsername(j, db_, userId);
    j["tags"] = loadTags(projectId);
    j["files"] = loadFiles(projectId);

    return SvcResult<JsonValue>::ok(std::move(j));
}

SvcResult<void> ProjectService::deleteProject(int userId, int projectId) {
    auto ownership = verifyOwnership(userId, projectId);
    if (ownership.isErr()) {
        return SvcResult<void>::err(ownership.error());
    }

    int affected = db_.execute("DELETE FROM projects WHERE id = $1",
                               {std::to_string(projectId)});
    if (affected == 0) {
        return SvcResult<void>::err(ServiceError::notFound("Project not found"));
    }

    if (activityController_) {
        activityController_->logActivity(userId, "project.deleted", "project", projectId);
    }

    return SvcResult<void>::ok();
}

// ─── File Attachments ────────────────────────────────────────

SvcResult<JsonValue> ProjectService::attachFile(int userId, int projectId, int fileId,
                                              const std::string& fileType, int displayOrder) {
    auto ownership = verifyOwnership(userId, projectId);
    if (ownership.isErr()) {
        return SvcResult<JsonValue>::err(ownership.error());
    }

    // Verify file exists and is owned by user
    auto file = db_.queryOne("SELECT id, filename, mime_type, size_bytes FROM files WHERE id = $1 AND owner_id = $2",
                             {std::to_string(fileId), std::to_string(userId)});
    if (!file) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("File not found or not owned by user"));
    }

    // Check for duplicate
    auto existing = db_.queryOne(
        "SELECT id FROM project_files WHERE project_id = $1 AND file_id = $2",
        {std::to_string(projectId), std::to_string(fileId)});
    if (existing) {
        return SvcResult<JsonValue>::err(ServiceError::conflict("File already attached to this project"));
    }

    auto row = db_.queryOne(
        "INSERT INTO project_files (project_id, file_id, file_type, display_order) "
        "VALUES ($1, $2, $3, $4) RETURNING id, file_id, file_type, display_order",
        {std::to_string(projectId), std::to_string(fileId), fileType,
         std::to_string(displayOrder)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to attach file"));
    }

    JsonValue j;
    j["id"] = row->getInt("id");
    j["file_id"] = row->getInt("file_id");
    j["file_type"] = row->get("file_type");
    j["display_order"] = row->getInt("display_order");
    j["filename"] = file->get("filename");
    j["mime_type"] = file->get("mime_type");
    j["size_bytes"] = file->getInt64("size_bytes");

    return SvcResult<JsonValue>::ok(std::move(j));
}

SvcResult<void> ProjectService::detachFile(int userId, int projectId, int fileId) {
    auto ownership = verifyOwnership(userId, projectId);
    if (ownership.isErr()) {
        return SvcResult<void>::err(ownership.error());
    }

    int affected = db_.execute(
        "DELETE FROM project_files WHERE project_id = $1 AND file_id = $2",
        {std::to_string(projectId), std::to_string(fileId)});

    if (affected == 0) {
        return SvcResult<void>::err(ServiceError::notFound("File not attached to this project"));
    }

    return SvcResult<void>::ok();
}

// ─── Feature Toggle ──────────────────────────────────────────

SvcResult<JsonValue> ProjectService::toggleFeatured(int userId, const std::string& userRole,
                                                  int projectId) {
    auto project = db_.queryOne("SELECT owner_id, is_featured FROM projects WHERE id = $1",
                                {std::to_string(projectId)});
    if (!project) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Project not found"));
    }

    if (project->getInt("owner_id") != userId && userRole != "admin") {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not authorized"));
    }

    bool newFeatured = !project->getBool("is_featured");
    auto row = db_.queryOne(
        "UPDATE projects SET is_featured = $1, updated_at = NOW() WHERE id = $2 "
        "RETURNING id, owner_id, title, description_md, cover_image_path, github_url, demo_url, area, status, sort_order, "
        "is_featured, is_public, created_at, updated_at",
        {newFeatured ? "true" : "false", std::to_string(projectId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to toggle featured"));
    }

    auto j = projectToJson(*row);
    addOwnerUsername(j, db_, row->getInt("owner_id"));
    j["tags"] = loadTags(projectId);

    return SvcResult<JsonValue>::ok(std::move(j));
}

// ─── Cover Image ─────────────────────────────────────────────

SvcResult<JsonValue> ProjectService::setCoverImage(int userId, int projectId, int fileId) {
    auto ownership = verifyOwnership(userId, projectId);
    if (ownership.isErr()) {
        return SvcResult<JsonValue>::err(ownership.error());
    }

    // Look up the file's filepath
    auto file = db_.queryOne("SELECT filepath FROM files WHERE id = $1 AND owner_id = $2",
                             {std::to_string(fileId), std::to_string(userId)});
    if (!file) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("File not found or not owned by user"));
    }

    std::string filepath = file->get("filepath");

    auto row = db_.queryOne(
        "UPDATE projects SET cover_image_path = $1, updated_at = NOW() WHERE id = $2 "
        "RETURNING id, owner_id, title, description_md, cover_image_path, github_url, demo_url, area, status, sort_order, "
        "is_featured, is_public, created_at, updated_at",
        {filepath, std::to_string(projectId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to set cover image"));
    }

    auto j = projectToJson(*row);
    addOwnerUsername(j, db_, userId);
    j["tags"] = loadTags(projectId);

    return SvcResult<JsonValue>::ok(std::move(j));
}

std::string ProjectService::getCoverImagePath(int userId, int projectId) {
    auto row = db_.queryOne(
        "SELECT cover_image_path, owner_id, is_public FROM projects WHERE id = $1",
        {std::to_string(projectId)});

    if (!row) {
        throw std::runtime_error("Project not found");
    }

    if (!row->getBool("is_public") && row->getInt("owner_id") != userId) {
        throw std::runtime_error("Not authorized");
    }

    if (row->isNull("cover_image_path")) {
        return "";
    }

    return row->get("cover_image_path");
}

} // namespace forge
