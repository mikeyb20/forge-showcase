#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

#include <optional>
#include <string>

namespace forge {

class GitHubService;
class ProjectActivityService;
class ProjectService;
class SearchService;

class ProjectController {
public:
    ProjectController(ProjectService& projectService,
                      GitHubService* githubService = nullptr,
                      SearchService* searchService = nullptr);

    // CRUD
    void create(RequestContext& ctx);         // POST /api/v1/projects
    void list(RequestContext& ctx);           // GET /api/v1/projects
    void get(RequestContext& ctx);            // GET /api/v1/projects/:id
    void update(RequestContext& ctx);         // PUT /api/v1/projects/:id
    void remove(RequestContext& ctx);         // DELETE /api/v1/projects/:id

    // File attachments
    void attachFile(RequestContext& ctx);     // POST /api/v1/projects/:id/files
    void detachFile(RequestContext& ctx);     // DELETE /api/v1/projects/:id/files/:file_id

    // Feature + cover
    void toggleFeatured(RequestContext& ctx); // PUT /api/v1/projects/:id/featured
    void setCoverImage(RequestContext& ctx);  // PUT /api/v1/projects/:id/cover
    void getCover(RequestContext& ctx);       // GET /api/v1/projects/:id/cover

    // GitHub integration
    void getReadme(RequestContext& ctx);      // GET /api/v1/projects/:id/readme
    void getRepoStats(RequestContext& ctx);   // GET /api/v1/projects/:id/github-stats
    void getActivity(RequestContext& ctx);    // GET /api/v1/projects/:id/activity (item 42)

    // Item 42: set after the background worker and automation state exist.
    void setActivityService(ProjectActivityService* activity) { activityService_ = activity; }

    // Search
    void search(RequestContext& ctx);         // GET /api/v1/search

private:
    ProjectService& projectService_;
    GitHubService* githubService_ = nullptr;
    SearchService* searchService_ = nullptr;
    ProjectActivityService* activityService_ = nullptr;

};

} // namespace forge
