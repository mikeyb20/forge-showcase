#pragma once

#include "Middleware.h"
#include "RateLimiter.h"
#include "Router.h"
#include "../util/Config.h"

#include <memory>

namespace forge {

class ActivityController;
class ApiTokenController;
class ApiTokenService;
class AssistantController;
class AssistantService;
class AssistantUsageService;
class ConversationService;
class LlmSettingsService;
class StorageMapStore;
class LocalModels;
class FolderBrowser;
class AutomationController;
class AutomationImportService;
class AutomationStateService;
class AuthService;
class BackupAlertService;
class SecurityAlertService;
class ChatController;
class ChatService;
class DashboardController;
class DashboardService;
class Database;
class DeviceController;
class EventController;
class EventService;
class ReminderController;
class CoverController;
class CoverShadeService;
class UiPrefsController;
class UiPrefsService;
class GamesController;
class GamesService;
class ReminderService;
class RSSService;
class WeatherService;
class ExchangeRateService;
class BackgroundWorker;
class LoopQueue;
class FileController;
class FileService;
class GitHubService;
class GithubImportController;
class GithubImportService;
class ImageController;
class ImageService;
class InviteController;
class MediaController;
class MediaService;
class NoteController;
class NoteService;
class NotificationController;
class NotificationService;
class PushService;
class ProjectController;
class ProjectActivityService;
class ProjectService;
class ReadinessService;
class SchedulerService;
class SearchService;
class SystemStatsService;
class AutomationTodoBackend;
class TodoSyncService;
class TodoController;
class TodoService;
class UserController;
class VisualTrackService;
class WebSocketManager;

struct AppContext {
    std::unique_ptr<Database> db;
    std::unique_ptr<AuthService> authService;
    std::unique_ptr<ActivityController> activityController;
    std::unique_ptr<UserController> userController;
    std::unique_ptr<InviteController> inviteController;
    std::unique_ptr<FileService> fileService;
    std::unique_ptr<FileController> fileController;
    std::unique_ptr<ChatService> chatService;
    std::unique_ptr<ChatController> chatController;
    std::unique_ptr<MediaService> mediaService;
    // Declared after fileService/mediaService ⇒ destroyed before them; its dtor
    // stops the ffmpeg worker thread (which only touches files on disk).
    std::unique_ptr<VisualTrackService> visualTrackService;
    std::unique_ptr<MediaController> mediaController;
    std::unique_ptr<ImageService> imageService;
    std::unique_ptr<ImageController> imageController;
    std::unique_ptr<PushService> pushService;          // declare BEFORE notificationService so it is destroyed last
    std::unique_ptr<NotificationService> notificationService;
    std::unique_ptr<NotificationController> notificationController;
    std::unique_ptr<DeviceController> deviceController;
    std::unique_ptr<ProjectService> projectService;
    std::unique_ptr<ProjectController> projectController;
    std::unique_ptr<NoteService> noteService;
    std::unique_ptr<NoteController> noteController;
    std::unique_ptr<EventService> eventService;
    std::unique_ptr<EventController> eventController;
    // ReminderService is declared BEFORE schedulerService so it is destroyed AFTER the
    // scheduler's dtor stop()s the worker thread — the "event_reminder" handler captures a
    // raw pointer to reminderService, so the worker must be stopped before it is torn down.
    std::unique_ptr<ReminderService> reminderService;
    std::unique_ptr<ReminderController> reminderController;
    // Same rule as reminderService: the "backup_alert_check" handler captures it.
    std::unique_ptr<BackupAlertService> backupAlertService;
    // Same rule: the "security_alert_check" handler captures it.
    std::unique_ptr<SecurityAlertService> securityAlertService;
    // Declared before schedulerService (destroyed after the worker stops):
    // the "automation_import" handler uses both.
    std::unique_ptr<GitHubService> githubService;
    std::unique_ptr<AutomationImportService> automationImportService;
    std::unique_ptr<AutomationController> automationController;
    // Dashboard To-dos / Focus Projects: reads automation_repo through githubService.
    std::unique_ptr<AutomationStateService> automationStateService;
    // Declared after `db` ⇒ destroyed before it; its dtor stop()s the worker
    // thread while the connection pool is still alive.
    std::unique_ptr<SchedulerService> schedulerService;
    std::unique_ptr<SearchService> searchService;
    std::unique_ptr<WeatherService> weatherService;
    std::unique_ptr<ExchangeRateService> exchangeRateService;
    // Item 18: one thread for slow upstream work (weather, rates) the event loop never
    // waits on. ~AppContext stops it first, before any service its jobs use is destroyed.
    std::unique_ptr<BackgroundWorker> backgroundWorker;
    // Thumbnails (item 21, PR 1e): its own thread, so a slow weather call never holds up a
    // photo and a batch of photos never delays the weather.
    std::unique_ptr<BackgroundWorker> imageWorker;
    // Audit A-18: Argon2 password checks run here, off the event loop; their
    // answers come back through loopQueue (which the Server polls).
    std::unique_ptr<BackgroundWorker> passwordWorker;
    std::unique_ptr<LoopQueue> loopQueue;
    std::unique_ptr<RSSService> rssService;
    std::unique_ptr<SystemStatsService> systemStatsService;
    std::unique_ptr<DashboardService> dashboardService;
    std::unique_ptr<DashboardController> dashboardController;
    std::unique_ptr<StorageMapStore> storageMapStore;  // where_is + its admin editor
    // The LLM settings page's local model list (its own refresh thread; controller holds a pointer).
    std::unique_ptr<LocalModels> localModels;
    std::unique_ptr<FolderBrowser> folderBrowser;      // its folder picker (fix list 25)
    // Declared after every service its skills use ⇒ destroyed before them. Null unless
    // assistant_enabled=true (docs/assistant.md).
    std::unique_ptr<AssistantService> assistantService;
    std::unique_ptr<AssistantController> assistantController;
    std::unique_ptr<AssistantUsageService> assistantUsageService;
    std::unique_ptr<ConversationService> conversationService;  // saved assistant chats
    std::unique_ptr<LlmSettingsService> llmSettingsService;  // admin LLM settings page
    std::unique_ptr<RateLimiter> authRateLimiter;
    std::unique_ptr<RateLimiter> generalRateLimiter;
    std::unique_ptr<WebSocketManager> wsManager;
    std::unique_ptr<ReadinessService> readinessService;  // GET /readyz
    // Add from GitHub (F-21). Declared last ⇒ destroyed before the db, GitHub
    // and project services it uses.
    std::unique_ptr<GithubImportService> githubImportService;
    // Item 42: project page commits + automation note; jobs on backgroundWorker.
    std::unique_ptr<ProjectActivityService> projectActivityService;
    std::unique_ptr<GithubImportController> githubImportController;
    // To-dos (F-27). Fix list 41: the sync's dtor stops its thread, which uses the git
    // side, the db and automationStateService (all declared earlier, so destroyed later).
    std::unique_ptr<AutomationTodoBackend> automationTodoBackend;
    std::unique_ptr<TodoSyncService> todoSyncService;
    std::unique_ptr<TodoService> todoService;
    std::unique_ptr<TodoController> todoController;
    // Placeholder-cover shades (fix list 54).
    std::unique_ptr<CoverShadeService> coverShadeService;
    std::unique_ptr<CoverController> coverController;
    // Per-user UI preferences (fix list 59).
    std::unique_ptr<UiPrefsService> uiPrefsService;
    std::unique_ptr<UiPrefsController> uiPrefsController;
    // Game demo builds under games_path (fix list 80). Empty path = feature off.
    std::unique_ptr<GamesService> gamesService;
    std::unique_ptr<GamesController> gamesController;
    // API tokens (Forge Hub F-08). tokenRateLimiter counts failed token tries
    // per client IP (AC-34), apart from the login bucket.
    std::unique_ptr<ApiTokenService> apiTokenService;
    std::unique_ptr<ApiTokenController> apiTokenController;
    std::unique_ptr<RateLimiter> tokenRateLimiter;

    AppContext();
    ~AppContext();
    AppContext(AppContext&&) noexcept;
    AppContext& operator=(AppContext&&) noexcept;

    // Create the full application context: database, auth, controllers
    static AppContext create(const Config& config);

    // Run pending database migrations (call after create, before accepting connections)
    void runMigrations(const Config& config);

    // On a fresh database (zero users), create the first admin from the
    // bootstrap_admin_* config keys. No-op if those keys are unset or any user
    // already exists. Call right after runMigrations.
    void bootstrapAdmin(const Config& config);
};

// Register all routes on the given router using the provided context
void registerRoutes(Router& router, const Config& config, AppContext& appCtx);

} // namespace forge
