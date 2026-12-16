#pragma once

#include <functional>
#include "../auth/AuthService.h"
#include "../core/Middleware.h"
#include "../db/Database.h"
#include "../util/ImageUtil.h"

namespace forge {

class ActivityController;
class FileService;

class BackgroundWorker;
class LoopQueue;

class UserController {
public:
    UserController(AuthService& authService, Database& db,
                   ActivityController* activityController = nullptr,
                   const std::string& storagePath = "./storage");

    // Origins whose pages may call /auth/refresh and /auth/logout (allowed_origins).
    void setAllowedOrigins(std::vector<std::string> origins) { allowedOrigins_ = std::move(origins); }

    // Auth endpoints
    void signup(RequestContext& ctx);
    void login(RequestContext& ctx);
    void refresh(RequestContext& ctx);
    void logout(RequestContext& ctx);

    // Two-step login (public-Forge L3; handlers in UserTwoStep.cpp)
    void loginTwoStep(RequestContext& ctx);          // POST /auth/login/two-step
    void twoStepStatus(RequestContext& ctx);         // GET  /users/me/two-step
    void twoStepSetup(RequestContext& ctx);          // POST /users/me/two-step/setup
    void twoStepEnable(RequestContext& ctx);         // POST /users/me/two-step/enable
    void twoStepDisable(RequestContext& ctx);        // POST /users/me/two-step/disable
    void twoStepRecoveryCodes(RequestContext& ctx);  // POST /users/me/two-step/recovery-codes
    void adminResetTwoStep(RequestContext& ctx);     // DELETE /admin/users/:id/two-step

    // Sign out every session (incident runbook): mine, one user's, everyone's.
    void revokeMySessions(RequestContext& ctx);       // POST /users/me/sessions/revoke-all
    void adminRevokeUserSessions(RequestContext& ctx);// POST /admin/users/:id/sessions/revoke
    void adminRevokeAllSessions(RequestContext& ctx); // POST /admin/sessions/revoke-all

    // Profile endpoints
    void getMe(RequestContext& ctx);
    void updateMe(RequestContext& ctx);
    void changePassword(RequestContext& ctx);
    void getPublicProfile(RequestContext& ctx);
    void getPublicProfileByUsername(RequestContext& ctx);
    void uploadAvatar(RequestContext& ctx);

    // Search users (for sharing UI)
    void searchUsers(RequestContext& ctx);

    // Public profile projects
    void getPublicProfileProjects(RequestContext& ctx);
    // All public projects with showcase fields, cursor-paginated
    void getPublicShowcaseProjects(RequestContext& ctx);

    // Lets deleteUser unlink the deleted user's derived files (visual-track
    // caches, thumbnails). Optional; without it only the rows are deleted.
    void setFileService(FileService* fileService) { fileService_ = fileService; }

    // Audit A-18: Argon2 runs on `worker`, answers come back through `loop`; so does
    // the avatar decode in forge-image-helper (S-07). Unset (tests): both run inline.
    void setOffLoop(BackgroundWorker* worker, LoopQueue* loop) {
        passwordWorker_ = worker;
        loopQueue_ = loop;
    }

    // Admin endpoints
    void listUsers(RequestContext& ctx);
    void updateUser(RequestContext& ctx);
    void deleteUser(RequestContext& ctx);

    struct UpdateBuilder {
        std::vector<std::string> setClauses;
        std::vector<std::string> params;
        int paramIndex = 1;
    };

    // Audit S-01: re-check the signed-in user's password AND a current two-step code
    // (body fields "password" and "code") before a sensitive admin action, then run
    // `then` on the loop. 403 when the user has no two-step login; 400 for a wrong code.
    void withPasswordAndTwoStep(RequestContext& ctx, std::function<void(RequestContext&)> then);

private:
    static bool requireJsonFields(RequestContext& ctx, const std::vector<std::string>& fields);
    static bool validateAndAddField(RequestContext& ctx, const JsonValue& body,
                                    const std::string& fieldName, bool nullable,
                                    UpdateBuilder& builder, size_t maxLength = 0,
                                    const std::vector<std::string>& allowedValues = {});
    void respondWithTokens(RequestContext& ctx, const AuthResult& authResult);
    void respondToLogin(RequestContext& ctx, SvcResult<AuthResult> result);
    // Check the signed-in user's password off the loop (lockout + cap), then run
    // `then` on the loop; a wrong/locked/busy password is answered here.
    void withConfirmedPassword(RequestContext& ctx, const std::string& password,
                               std::function<void(RequestContext&)> then);
    void applyProfileUpdate(RequestContext& ctx, bool passwordConfirmed);
    void storeNewPassword(RequestContext& ctx, const std::string& newHash);
    void twoStepSetupConfirmed(RequestContext& ctx);
    void twoStepDisableConfirmed(RequestContext& ctx);
    static bool wantsRefreshTokenInBody(const RequestContext& ctx);
    bool refusedAsCrossSite(RequestContext& ctx) const;
    void saveResizedAvatar(RequestContext& ctx, const ResizedImage& resized, const std::string& ext);

    BackgroundWorker* passwordWorker_ = nullptr;
    LoopQueue* loopQueue_ = nullptr;
    AuthService& authService_;
    Database& db_;
    ActivityController* activityController_;
    std::string storagePath_;
    FileService* fileService_ = nullptr;
    std::vector<std::string> allowedOrigins_;
};

} // namespace forge
