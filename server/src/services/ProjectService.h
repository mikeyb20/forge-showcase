#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"
#include "TagService.h"

#include <optional>
#include <string>

namespace forge {

class ActivityController;

class ProjectService {
public:
    ProjectService(Database& db, ActivityController* activityController = nullptr);

    // CRUD
    SvcResult<JsonValue> createProject(int userId, const JsonValue& body);
    SvcResult<JsonValue> listProjects(int userId, const std::string& cursor, int limit,
                                    const std::string& tag, int ownerFilter, bool featuredOnly);
    SvcResult<JsonValue> getProject(int userId, int projectId);
    // Audit A-8: the server's GitHub token is used only for projects an admin owns.
    bool ownerIsAdmin(int projectId);
    SvcResult<JsonValue> updateProject(int userId, int projectId, const JsonValue& body);
    SvcResult<void> deleteProject(int userId, int projectId);

    // File attachments
    SvcResult<JsonValue> attachFile(int userId, int projectId, int fileId,
                                 const std::string& fileType, int displayOrder);
    SvcResult<void> detachFile(int userId, int projectId, int fileId);

    // Feature toggle
    SvcResult<JsonValue> toggleFeatured(int userId, const std::string& userRole, int projectId);

    // Cover image
    SvcResult<JsonValue> setCoverImage(int userId, int projectId, int fileId);

    // Cover image serving helper
    std::string getCoverImagePath(int userId, int projectId);

    // Showcase fields: area (free text, <=64), status (active|shipped|paused|retired)
    // and sort_order (ascending). Empty strings clear area/status.
    struct ShowcaseFields {
        std::optional<std::string> area;
        std::optional<std::string> status;
        std::optional<int> sortOrder;
    };
    static bool isValidStatus(const std::string& status);
    static SvcResult<ShowcaseFields> parseShowcaseFields(const JsonValue& body);

private:
    SvcResult<void> verifyOwnership(int userId, int projectId);
    JsonValue projectToJson(const Row& row);
    JsonValue loadTags(int projectId);
    JsonValue loadFiles(int projectId);
    void saveTags(int ownerId, int projectId, const JsonValue& tags);

    Database& db_;
    TagService tags_;
    ActivityController* activityController_ = nullptr;
};

} // namespace forge
