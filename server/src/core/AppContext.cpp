#include "AppContext.h"
#include "HttpResponse.h"
#include "RateLimiter.h"
#include "DownloadsHandler.h"
#include "GamesHandler.h"
#include "StaticFileHandler.h"
#include "WebSocket.h"
#include "../api/ActivityController.h"
#include "../api/ApiTokenController.h"
#include "../api/AssistantController.h"
#include "../api/AutomationController.h"
#include "../api/DeviceController.h"
#include "../api/FileController.h"
#include "../api/ImageController.h"
#include "../api/InviteController.h"
#include "../api/UserController.h"
#include "../api/ChatController.h"
#include "../api/MediaController.h"
#include "../api/NotificationController.h"
#include "../api/DashboardController.h"
#include "../api/NoteController.h"
#include "../api/EventController.h"
#include "../api/GithubImportController.h"
#include "../api/ReminderController.h"
#include "../api/CoverController.h"
#include "../api/UiPrefsController.h"
#include "../api/GamesController.h"
#include "../api/ProjectController.h"
#include "../api/TodoController.h"
#include "../services/AssistantService.h"
#include "../services/ConversationService.h"
#include "../services/assistant/AnthropicLlmClient.h"
#include "../services/assistant/AssistantSkills.h"
#include "../services/assistant/AssistantUsage.h"
#include "../services/assistant/LlmSettings.h"
#include "../services/assistant/LocalModels.h"
#include "../services/assistant/StorageMap.h"
#include "../services/assistant/FolderBrowser.h"
#include "../services/AutomationImportService.h"
#include "../services/AutomationStateService.h"
#include "../services/AutomationTodoBackend.h"
#include "../services/TodoSyncService.h"
#include "../services/TodoService.h"
#include "../services/BackupAlertService.h"
#include "../services/SecurityAlertService.h"
#include "../services/ChatService.h"
#include "../services/DashboardService.h"
#include "../services/ExpoPushProvider.h"
#include "../services/NotificationService.h"
#include "../services/GitHubService.h"
#include "../services/GithubImportService.h"
#include "../services/ProjectActivityService.h"
#include "../services/NoteService.h"
#include "../services/EventService.h"
#include "../services/ReminderService.h"
#include "../services/CoverShadeService.h"
#include "../services/UiPrefsService.h"
#include "../services/GamesService.h"
#include "../services/ProjectService.h"
#include "../services/ReadinessService.h"
#include "../services/RSSService.h"
#include "../services/SchedulerService.h"
#include "../services/SearchService.h"
#include "../services/SystemStatsService.h"
#include "../services/WeatherService.h"
#include "../services/ExchangeRateService.h"
#include "../util/BackgroundWorker.h"
#include "LoopQueue.h"
#include "../services/FileService.h"
#include "../services/ImageService.h"
#include "../services/MediaService.h"
#include "../services/VisualTrackService.h"
#include "../auth/ApiTokenService.h"
#include "../auth/AuthMiddleware.h"
#include "../auth/AuthService.h"
#include "../db/Database.h"
#include "../db/Migrations.h"
#include "../util/Constants.h"
#include "../util/Crypto.h"
#include "../util/FileUtil.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <chrono>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <set>
#include <stdexcept>
#include <thread>

namespace forge {

namespace {

// E7: a server started before Postgres accepted connections used to stay up in "degraded
// mode" with no /api/v1 routes, and systemd never restarted it. With db_connection set, keep
// trying for db_startup_retry_seconds (default 20, inside deploy.sh's 30 s health wait), then
// throw: Server::run fails, main exits 1 and systemd (Restart=always) starts Forge again.
// Without db_connection (tests and tools) the server still starts without a database.
std::unique_ptr<Database> connectDatabase(const Config& config) {
    const bool configured = !config.get("db_connection", "").empty();
    const int retrySeconds = std::max(
        0, config.getInt("db_startup_retry_seconds", constants::DB_STARTUP_RETRY_SECONDS));
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(retrySeconds);
    for (int attempt = 1;; ++attempt) {
        std::unique_ptr<Database> db;
        try {
            db = std::make_unique<Database>(config);
        } catch (const std::exception& e) {
            Logger::error("db", "Database initialization failed", {{"error", std::string(e.what())}});
        }
        if (!configured) return db;
        if (db && db->isConnected()) {
            if (attempt > 1) Logger::info("db", "Database reachable", {{"attempts", attempt}});
            return db;
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            throw std::runtime_error("Database unreachable after " +
                                     std::to_string(retrySeconds) + " s; exiting so the " +
                                     "service manager restarts Forge");
        }
        Logger::warn("db", "Database not reachable yet, retrying",
                     {{"attempt", attempt}, {"retry_seconds", retrySeconds}});
        std::this_thread::sleep_for(std::chrono::seconds(1));
    }
}

}  // namespace

AppContext::AppContext() = default;
AppContext::~AppContext() {
    // Jobs on the shared worker call into services declared all over this struct: finish
    // the running one and drop the rest before any member is destroyed.
    if (passwordWorker) passwordWorker->stop();
    if (backgroundWorker) backgroundWorker->stop();
    if (imageWorker) imageWorker->stop();
}
AppContext::AppContext(AppContext&&) noexcept = default;
AppContext& AppContext::operator=(AppContext&&) noexcept = default;

AppContext AppContext::create(const Config& config) {
    AppContext ctx;

    // E7: throws when a configured database stays unreachable (Server::run then fails).
    ctx.db = connectDatabase(config);

    // Run pending migrations BEFORE constructing services: several service
    // constructors query tables (e.g. message_reads), which don't exist yet on a
    // fresh database. Migrating first makes the first boot on an empty DB work.
    if (ctx.db && ctx.db->isConnected()) {
        ctx.runMigrations(config);
    }

    // Initialize auth services (requires database)
    if (ctx.db && ctx.db->isConnected()) {
        try {
            std::string storagePath = config.get("storage_path", "./storage");
            ctx.authService = std::make_unique<AuthService>(*ctx.db, config);
            // S-06: move every two-step secret still under the jwt_secret key to totp_key
            // now, so a later jwt_secret rotation can't break anyone's codes.
            ctx.authService->twoStep().reencryptSecrets();
            ctx.apiTokenService = std::make_unique<ApiTokenService>(*ctx.db);
            ctx.apiTokenController = std::make_unique<ApiTokenController>(*ctx.apiTokenService);
            ctx.activityController = std::make_unique<ActivityController>(*ctx.db);
            ctx.loopQueue = std::make_unique<LoopQueue>();
            ctx.passwordWorker = std::make_unique<BackgroundWorker>("passwords", 64);
            ctx.userController = std::make_unique<UserController>(
                *ctx.authService, *ctx.db, ctx.activityController.get(), storagePath);
            ctx.userController->setOffLoop(ctx.passwordWorker.get(), ctx.loopQueue.get());
            ctx.userController->setAllowedOrigins(allowedOrigins(config));
            ctx.inviteController = std::make_unique<InviteController>(
                *ctx.db, config.get("server_name", "Forge"));
            ctx.fileService = std::make_unique<FileService>(*ctx.db, storagePath, ctx.activityController.get());
            {
                int64_t maxUpload = config.getInt64("max_upload_bytes",
                                                    FileService::DEFAULT_MAX_UPLOAD_BYTES);
                if (maxUpload <= 0) {
                    Logger::warn("config", "max_upload_bytes must be > 0; using default",
                                 {{"value", config.get("max_upload_bytes")}});
                    maxUpload = FileService::DEFAULT_MAX_UPLOAD_BYTES;
                }
                ctx.fileService->setMaxUploadBytes(maxUpload);
            }
            ctx.fileController = std::make_unique<FileController>(*ctx.fileService);
            ctx.userController->setFileService(ctx.fileService.get());
            ctx.chatService = std::make_unique<ChatService>(*ctx.db, ctx.activityController.get());
            ctx.chatController = std::make_unique<ChatController>(*ctx.chatService);
            ctx.mediaService = std::make_unique<MediaService>(*ctx.db, *ctx.fileService, storagePath,
                                                              ctx.activityController.get());
            // Visual tracks: ffmpeg runs on the service's own worker thread, never here.
            ctx.visualTrackService = std::make_unique<VisualTrackService>(
                *ctx.fileService, storagePath, config.get("ffmpeg_path", "ffmpeg"));
            ctx.mediaController = std::make_unique<MediaController>(
                *ctx.mediaService, ctx.visualTrackService.get());
            ctx.imageService = std::make_unique<ImageService>(*ctx.db, *ctx.fileService, storagePath);
            // Thumbnails are made here, off the event loop (about 150 ms per 12 MP photo).
            // Room for a few hundred photos dropped at once; past that, first view queues it.
            ctx.imageWorker = std::make_unique<BackgroundWorker>("images", 512);
            ctx.imageService->setWorker(ctx.imageWorker.get());
            ctx.imageController = std::make_unique<ImageController>(*ctx.imageService);
            ctx.notificationService = std::make_unique<NotificationService>(*ctx.db);
            ctx.notificationController = std::make_unique<NotificationController>(*ctx.notificationService);
            ctx.pushService = std::make_unique<ExpoPushProvider>(
                *ctx.db, config.get("expo_access_token", ""));
            ctx.deviceController = std::make_unique<DeviceController>(*ctx.db);
            ctx.projectService = std::make_unique<ProjectService>(*ctx.db, ctx.activityController.get());
            ctx.githubService = std::make_unique<GitHubService>(
                config.get("github_api_token", ""),
                config.getInt("github_cache_ttl_seconds", 3600));
            ctx.githubService->setApiUrl(
                config.get("github_api_url", GitHubService::kDefaultApiUrl));
            ctx.searchService = std::make_unique<SearchService>(*ctx.db);
            ctx.projectController = std::make_unique<ProjectController>(
                *ctx.projectService, ctx.githubService.get(), ctx.searchService.get());
            // Add from GitHub (F-21): one named repo at a time, admin only.
            ctx.githubImportService = std::make_unique<GithubImportService>(
                *ctx.db, *ctx.githubService, *ctx.projectService,
                config.get("github_default_owner", ""));
            ctx.githubImportController =
                std::make_unique<GithubImportController>(*ctx.githubImportService);
            ctx.noteService = std::make_unique<NoteService>(*ctx.db);
            ctx.noteController = std::make_unique<NoteController>(*ctx.noteService);
            ctx.eventService = std::make_unique<EventService>(*ctx.db);
            ctx.eventController = std::make_unique<EventController>(*ctx.eventService);
            // Scheduler: start() is owned by Server (no event loop exists at create-time).
            // The "event_reminder" handler is registered below, after ReminderService exists.
            ctx.schedulerService = std::make_unique<SchedulerService>(
                *ctx.db,
                config.getInt("scheduler_tick_seconds", 30),
                config.getInt("scheduler_batch_limit", 50));
            // Daily delete of expired refresh-token sessions (migration 028).
            ctx.authService->schedule(*ctx.schedulerService);

            // Event reminders (chunk 69): scheduled push via the scheduler. Depends on the
            // scheduler, notification, and event services all existing by now.
            ctx.reminderService = std::make_unique<ReminderService>(
                *ctx.db, *ctx.schedulerService, *ctx.notificationService, *ctx.eventService);
            ctx.reminderController = std::make_unique<ReminderController>(*ctx.reminderService);

            // Re-arm reminders when an event's time/rrule changes.
            ctx.eventService->setReminderHook(
                [rs = ctx.reminderService.get()](int eventId) { rs->rescheduleForEvent(eventId); });

            // Register the scheduler handler for reminder ticks (runs on the worker thread).
            ctx.schedulerService->registerHandler(
                "event_reminder",
                [rs = ctx.reminderService.get()](const JsonValue& payload) {
                    return rs->handleReminderJob(payload);
                });
            ctx.weatherService = std::make_unique<WeatherService>(
                config.getInt("weather_cache_ttl_seconds", 1800),
                config.get("weather_forecast_url", WeatherService::kDefaultForecastUrl),
                config.get("weather_geocode_url", WeatherService::kDefaultGeocodeUrl));
            ctx.rssService = std::make_unique<RSSService>(*ctx.db);
            ctx.rssService->setAllowPrivateHosts(config.getBool("rss_allow_private_hosts", false));
            ctx.systemStatsService = std::make_unique<SystemStatsService>(
                storagePath,
                config.get("backup_status_path", SystemStatsService::kDefaultBackupStatusPath));
            ctx.exchangeRateService = std::make_unique<ExchangeRateService>(
                config.get("fx_valet_url", ExchangeRateService::kDefaultValetUrl));
            // Item 18: weather and rate lookups run here, never on the event loop. The
            // dashboard routes and skills read the cache; a miss answers "pending".
            ctx.backgroundWorker = std::make_unique<BackgroundWorker>("upstream");
            ctx.weatherService->setWorker(ctx.backgroundWorker.get());
            ctx.exchangeRateService->setWorker(ctx.backgroundWorker.get());
            // Items 26 and 28: feed fetches and GitHub repo lookups run there too.
            ctx.rssService->setWorker(ctx.backgroundWorker.get());
            if (ctx.githubImportService) {
                ctx.githubImportService->setWorker(ctx.backgroundWorker.get());
            }
            // Fix list 32: the Projects page's README and repo stats too.
            ctx.githubService->setWorker(ctx.backgroundWorker.get());
            // automation_* keys: shared by the briefs import (below) and the
            // dashboard's To-dos / Focus Projects widgets. Off while
            // automation_repo is empty; a bad value turns both off with a log line.
            auto automationConfig = AutomationImportConfig::fromConfig(config);
            const std::string automationProblem =
                automationConfig.enabled() ? automationConfig.validate() : "";
            if (automationConfig.enabled() && automationProblem.empty()) {
                ctx.automationStateService = std::make_unique<AutomationStateService>(
                    *ctx.db, *ctx.githubService, automationConfig);
                // Item 27: GitHub reads run on the shared worker; widgets get 202 pending
                // until the first copy lands. Fetch it now so the first view rarely waits.
                ctx.automationStateService->setWorker(ctx.backgroundWorker.get());
                ctx.automationStateService->prefetch();
            }
            // Item 42: each project page's recent commits and automation note.
            ctx.projectActivityService = std::make_unique<ProjectActivityService>(
                *ctx.projectService, *ctx.githubService, ctx.automationStateService.get());
            ctx.projectActivityService->setWorker(ctx.backgroundWorker.get());
            ctx.projectController->setActivityService(ctx.projectActivityService.get());
            // To-dos (F-27, D-42): everyone's list is rows in the todos table. Fix list 41:
            // the automation owner's too, kept in step with the automation repo's
            // state/todos.json by TodoSyncService (its own thread; git + todos.py apply in
            // automation_clone_path, empty = read-only and pulled from GitHub).
            if (ctx.automationStateService) {
                auto todoConfig = AutomationTodoConfig::fromConfig(config);
                const std::string todoProblem = todoConfig.validate();
                if (!todoProblem.empty()) {
                    Logger::error("todos", "Automation to-do sync read-only: bad config",
                                  {{"problem", todoProblem}});
                    todoConfig.clonePath.clear();
                }
                if (todoConfig.writable()) {
                    ctx.automationTodoBackend = std::make_unique<AutomationTodoBackend>(
                        std::move(todoConfig), std::make_unique<ProcessTodoRunner>());
                }
                ctx.todoSyncService = std::make_unique<TodoSyncService>(
                    *ctx.db, *ctx.automationStateService, ctx.automationTodoBackend.get());
                // Audit S-01: a new todos.py version is announced to every admin.
                if (ctx.notificationService) {
                    auto* notifications = ctx.notificationService.get();
                    auto* db = ctx.db.get();
                    ctx.todoSyncService->setAlert(
                        [notifications, db](const std::string& title, const std::string& body) {
                            auto admins = db->query(
                                "SELECT id FROM users WHERE role = 'admin' ORDER BY id", {});
                            for (const auto& row : admins) {
                                notifications->createScheduled(row.getInt("id"), "security",
                                                               title, body, "/settings");
                            }
                        });
                }
                ctx.todoSyncService->start();
            }
            ctx.todoService = std::make_unique<TodoService>(
                *ctx.db, ctx.automationStateService.get(), ctx.todoSyncService.get());
            ctx.todoController = std::make_unique<TodoController>(*ctx.todoService);
            // Placeholder-cover shades (fix list 54, migration 033).
            ctx.coverShadeService = std::make_unique<CoverShadeService>(*ctx.db);
            ctx.coverController = std::make_unique<CoverController>(*ctx.coverShadeService);
            // Per-user UI preferences, e.g. the menu folders (fix list 59, migration 034).
            ctx.uiPrefsService = std::make_unique<UiPrefsService>(*ctx.db);
            ctx.uiPrefsController = std::make_unique<UiPrefsController>(*ctx.uiPrefsService);
            // Game demo builds (fix list 80): read from games_path, no database.
            ctx.gamesService = std::make_unique<GamesService>(config.get("games_path", ""));
            ctx.gamesController = std::make_unique<GamesController>(*ctx.gamesService, *ctx.authService);
            ctx.dashboardService = std::make_unique<DashboardService>(*ctx.db);
            ctx.dashboardController = std::make_unique<DashboardController>(
                *ctx.dashboardService, ctx.weatherService.get(), ctx.rssService.get(),
                ctx.systemStatsService.get(), ctx.exchangeRateService.get(),
                ctx.automationStateService.get());
            {
                // Every 10 minutes, refresh what expires within 15, so a widget rarely
                // meets an empty or stale cache. Queues work only; the scheduler never waits.
                constexpr const char* kWarmJob = "upstream_warm";
                constexpr int kWarmEverySeconds = 600;
                auto* sched = ctx.schedulerService.get();
                auto* weather = ctx.weatherService.get();
                auto* fx = ctx.exchangeRateService.get();
                auto* automation = ctx.automationStateService.get();  // null when off
                sched->registerHandler(
                    kWarmJob, [sched, weather, fx, automation](const JsonValue&) -> Result<void> {
                        auto next = sched->enqueueIn(kWarmJob, JsonValue::object(),
                                                     kWarmEverySeconds, 1, kWarmJob);
                        if (!next.isOk()) {
                            Logger::warn("worker", "Upstream warm-up not re-queued",
                                         {{"error", next.error()}});
                        }
                        const auto ahead = std::chrono::seconds(kWarmEverySeconds + 300);
                        int queued = weather->warm(ahead) + fx->warm(ahead);
                        if (automation) queued += automation->warm(ahead);
                        if (queued > 0) {
                            Logger::debug("worker", "Upstream warm-up queued", {{"jobs", queued}});
                        }
                        return Result<void>::ok();
                    });
                auto first = sched->enqueueIn(kWarmJob, JsonValue::object(), kWarmEverySeconds,
                                              1, kWarmJob);
                if (!first.isOk()) {
                    Logger::warn("worker", "Upstream warm-up not scheduled",
                                 {{"error", first.error()}});
                }
            }

            // Local LLM assistant (docs/assistant.md). Off unless configured: the model
            // runs as a separate local service (deploy/assistant/forge-llm.service).
            if (config.getBool("assistant_enabled", false)) {
                AssistantServices skillServices;
                skillServices.notes = ctx.noteService.get();
                skillServices.events = ctx.eventService.get();
                skillServices.search = ctx.searchService.get();
                skillServices.notifications = ctx.notificationService.get();
                skillServices.files = ctx.fileService.get();
                // M-26 skills (F-31, D-68): each runs through the service its REST route uses.
                skillServices.media = ctx.mediaService.get();
                skillServices.todos = ctx.todoService.get();
                skillServices.rates = ctx.exchangeRateService.get();
                skillServices.projects = ctx.projectService.get();
                skillServices.automation = ctx.automationStateService.get();
                skillServices.stats = ctx.systemStatsService.get();
                skillServices.db = ctx.db.get();
                // Fix list 5/6: widget data, the admin storage map.
                skillServices.weather = ctx.weatherService.get();
                skillServices.dashboard = ctx.dashboardService.get();
                ctx.storageMapStore = std::make_unique<StorageMapStore>(*ctx.db);
                skillServices.storageMap = ctx.storageMapStore.get();
                // Folder picker for the storage map: approved roots from server.conf only.
                // Folder reads run on the shared worker (item 18), so a sleeping drive never
                // holds the event loop; the page gets 202 pending and asks again.
                FolderBrowser::Runner folderRunner;
                if (auto* worker = ctx.backgroundWorker.get()) {
                    folderRunner = [worker](const std::string& key, std::function<void()> job) {
                        const auto r = worker->submit(key, std::move(job));
                        // Duplicate can't happen for a new slot; treat it like Full so
                        // a slot is never left waiting on a job that won't report back.
                        return r == BackgroundWorker::Submit::Queued;
                    };
                }
                ctx.folderBrowser = std::make_unique<FolderBrowser>(
                    FolderBrowser::rootsFromConfig(config), std::move(folderRunner));
                // Models (docs/assistant.md "LLM settings"): server.conf's assistant_* keys are
                // the defaults; the admin LLM settings page (saved in runtime_config) overrides
                // them live. A Claude route prefers Claude and falls back to the local model
                // when Claude can't be used (no key, budget used up, Anthropic down).
                auto claudeCfg = ClaudeConfig::fromConfig(config);
                auto ledger = std::make_shared<SpendLedger>(claudeCfg.caps);
                ledger->load(*ctx.db);
                // The answer skill is registered always; it is offered only to Claude routes.
                skillServices.generalAnswers = true;
                Database* db = ctx.db.get();
                ctx.llmSettingsService = std::make_unique<LlmSettingsService>(
                    db, LlmSettings::fromConfig(config), claudeCfg, ledger);
                ctx.llmSettingsService->load();
                const LlmSettings& llm = ctx.llmSettingsService->current();
                if (llm.defaultModel.provider == "claude" && !claudeCfg.usable()) {
                    Logger::warn("assistant", "Claude can't be used; replies come from the local model",
                                 {{"reason", claudeCfg.error}});
                }

                ctx.assistantService = std::make_unique<AssistantService>(
                    buildAssistantSkills(skillServices), nullptr);
                AssistantService::ProviderInfo info;
                info.ledger = ledger;
                ctx.assistantService->setProviderInfo(info);
                // Workers may not touch the DB: persist the month's Claude spend from
                // the event loop, after each submit/poll that changed it.
                ctx.assistantService->setEventLoopHook([ledger, db] { ledger->save(*db); });
                // One assistant_usage row per request (F-32), handed over on the event
                // loop; NF-15 roll-up runs daily on the scheduler.
                ctx.assistantUsageService = std::make_unique<AssistantUsageService>(*db);
                ctx.assistantService->setUsageSink(
                    [store = ctx.assistantUsageService.get()](const AssistantUsageRow& row) {
                        (void)store->record(row);
                    });
                ctx.assistantUsageService->schedule(*ctx.schedulerService);
                // Saved conversations (/assistant page): replies of turns that named one are
                // stored on the event loop when they are produced.
                ctx.conversationService = std::make_unique<ConversationService>(*db);
                ctx.assistantService->setReplySink(
                    [conv = ctx.conversationService.get()](const AssistantService::Request& req,
                                                           const SvcResult<JsonValue>& reply) {
                        conv->recordReply(req, reply);
                    });
                // Installed local models for the settings page's dropdown (fix list 24):
                // the endpoint's /v1/models plus *.gguf files in assistant_models_dir.
                ctx.localModels = std::make_unique<LocalModels>(
                    config.get("assistant_models_dir", "/srv/models"));
                ctx.assistantController = std::make_unique<AssistantController>(
                    *ctx.assistantService, ctx.assistantUsageService.get(),
                    ctx.llmSettingsService.get(), ctx.conversationService.get(),
                    ctx.storageMapStore.get(), ctx.localModels.get(), ctx.folderBrowser.get());
                ctx.assistantController->applySettings();
                if (!ctx.assistantService->routing()->defaultRoute.client) {
                    Logger::warn("assistant", "Assistant enabled but no model configured", {});
                }
                Logger::info("assistant", "Assistant enabled",
                             {{"skills", ctx.assistantService->registry().skills().size()},
                              {"provider", llm.defaultModel.provider},
                              {"model", llm.labelFor(llm.defaultModel)},
                              {"routing", llm.routing}});
            }

            // Wire notification service into file service for folder share notifications
            ctx.fileService->setNotificationService(ctx.notificationService.get());

            // Wire notification service into chat controller so REST message
            // sends fan out notifications + push, matching the WebSocket path.
            ctx.chatController->setNotificationService(ctx.notificationService.get());

            // Wire notification service into chat service so marking a channel
            // read also clears that channel's chat_message notifications.
            ctx.chatService->setNotificationService(ctx.notificationService.get());

            // Wire WS broadcast into ChatController for REST message delivery
            // (wired later in Server::initialize when wsManager exists)

            // Wire post-upload callback: image/* → ImageService (thumbnail + EXIF),
            // everything else (audio) → MediaService (ID3 extraction).
            auto* ms = ctx.mediaService.get();
            auto* is = ctx.imageService.get();
            ctx.fileService->setPostUploadCallback(
                [ms, is](int fId, int uId, const std::string& path, const std::string& mime) {
                    if (mime.rfind("image/", 0) == 0) is->queueImage(fId, uId, path, mime);
                    else ms->extractAndStore(fId, uId, path, mime);
                });

            // One-time fix-up of MP3 lengths stored by an older estimator. Runs in
            // batches on the scheduler worker so a large library never delays
            // startup; each batch queues the next until no rows are left.
            auto* sched = ctx.schedulerService.get();
            sched->registerHandler(
                "media_duration_backfill",
                [ms, sched](const JsonValue& payload) -> Result<void> {
                    int after = payload.value("after", 0);
                    auto batch = ms->backfillMp3DurationBatch(after, MediaService::kBackfillBatchSize);
                    if (batch.updated > 0) {
                        Logger::info("media", "Recomputed MP3 durations",
                                     {{"files", batch.updated}});
                    }
                    if (batch.scanned == MediaService::kBackfillBatchSize) {
                        JsonValue next = JsonValue::object();
                        next["after"] = batch.lastFileId;
                        auto r = sched->enqueueIn("media_duration_backfill", next, 0, 3,
                                                  "media_duration_backfill");
                        if (!r.isOk()) return Result<void>::err(r.error());
                    }
                    return Result<void>::ok();
                });
            auto queued = sched->enqueueIn("media_duration_backfill", JsonValue::object(), 0, 3,
                                           "media_duration_backfill");
            if (!queued.isOk()) {
                Logger::warn("media", "MP3 duration backfill not scheduled",
                             {{"error", queued.error()}});
            }

            // Hourly "backup overdue" check for admins. Off unless the host
            // actually runs scripts/backup.sh (dev/test setups have no backups).
            if (config.getBool("backup_alerts_enabled", false)) {
                ctx.backupAlertService = std::make_unique<BackupAlertService>(
                    *ctx.db, *ctx.notificationService,
                    config.get("backup_status_path", SystemStatsService::kDefaultBackupStatusPath));
                ctx.backupAlertService->schedule(*sched);
            }

            // Security alerts for admins: failed-login bursts and new admin
            // sign-ins (docs/incident.md). Off unless the host turns it on.
            if (config.getBool("security_alerts_enabled", false)) {
                // T7: alert times in the box's local zone (the same key the briefs use).
                ctx.securityAlertService = std::make_unique<SecurityAlertService>(
                    *ctx.db, *ctx.notificationService,
                    config.get("automation_timezone", "America/Toronto"));
                ctx.securityAlertService->schedule(*sched);
            }

            // Briefs import from GitHub (Forge Hub F-10). Off while automation_repo
            // is empty; a bad automation_* value turns it off with a log line.
            {
                if (automationConfig.enabled()) {
                    if (!automationProblem.empty()) {
                        Logger::error("automation", "Briefs import off: bad config",
                                      {{"problem", automationProblem}});
                    } else {
                        auto svc = std::make_unique<AutomationImportService>(
                            *ctx.db, *ctx.noteService, *ctx.githubService,
                            *ctx.notificationService, std::move(automationConfig));
                        if (svc->schedule(*sched)) ctx.automationImportService = std::move(svc);
                    }
                }
                ctx.automationController = std::make_unique<AutomationController>(
                    ctx.automationImportService.get(), sched);
            }
        } catch (const std::exception& e) {
            Logger::warn("general", "Auth service initialization failed, auth endpoints disabled",
                         {{"error", std::string(e.what())}});
        }
    }

    // Readiness (GET /readyz). Expected migrations = the files this release
    // shipped in migrations_path, scanned once at boot.
    {
        std::set<int> knownMigrations;
        if (ctx.db) {
            try {
                Migrations migrations(*ctx.db, config.get("migrations_path", "../src/db/migrations"));
                for (const auto& [version, file] : migrations.scanMigrationFiles()) {
                    knownMigrations.insert(version);
                }
            } catch (const std::exception& e) {
                Logger::warn("db", "Readiness: could not scan migrations",
                             {{"error", std::string(e.what())}});
            }
        }
        ctx.readinessService = std::make_unique<ReadinessService>(
            ctx.db.get(), config.get("storage_path", "./storage"), std::move(knownMigrations));
    }

    // Rate limiter for auth endpoints
    RateLimiter::Config rlConfig;
    rlConfig.maxTokens = config.getInt("auth_rate_limit_max", 10);
    rlConfig.refillRate = config.getInt("auth_rate_limit_refill", 1);
    ctx.authRateLimiter = std::make_unique<RateLimiter>(rlConfig);
    // Failed API-token tries, per client IP: same limits as login (AC-34).
    ctx.tokenRateLimiter = std::make_unique<RateLimiter>(rlConfig);

    // General rate limiter for all API endpoints
    RateLimiter::Config generalRlConfig;
    generalRlConfig.maxTokens = config.getInt("general_rate_limit_max", constants::GENERAL_RATE_LIMIT_MAX);
    generalRlConfig.refillRate = config.getInt("general_rate_limit_refill", constants::GENERAL_RATE_LIMIT_REFILL);
    ctx.generalRateLimiter = std::make_unique<RateLimiter>(generalRlConfig);

    return ctx;
}

void AppContext::runMigrations(const Config& config) {
    if (!db || !db->isConnected()) return;

    try {
        std::string migrationsDir = config.get("migrations_path", "../src/db/migrations");
        Migrations migrations(*db, migrationsDir);
        migrations.runPending();
    } catch (const std::exception& e) {
        Logger::error("db", "Migration failed", {{"error", std::string(e.what())}});
        throw;
    }
}

void AppContext::bootstrapAdmin(const Config& config) {
    if (!db || !db->isConnected()) return;

    // Stored trimmed, like sign-up (E2); sign-in matches it ignoring case.
    std::string username = AuthService::normalizeIdentifier(config.get("bootstrap_admin_username"));
    std::string email = AuthService::normalizeIdentifier(config.get("bootstrap_admin_email"));
    std::string password = config.get("bootstrap_admin_password");
    if (username.empty() || email.empty() || password.empty()) return;  // not requested

    auto rows = db->query("SELECT COUNT(*) AS n FROM users", {});
    if (!rows.empty() && rows[0].getInt("n") > 0) return;  // only on an empty DB

    if (auto problem = AuthService::passwordProblem(password, "bootstrap_admin_password")) {
        Logger::error("bootstrap", *problem + "; skipping admin creation", {});
        return;
    }

    db->query(
        "INSERT INTO users (username, email, password_hash, role) "
        "VALUES ($1, $2, $3, 'admin')",
        {username, email, Crypto::hashPassword(password)});
    Logger::info("bootstrap", "Created bootstrap admin", {{"username", username}});
}

static void serveAvatar(RequestContext& ctx, const std::string& storagePath) {
    auto it = ctx.pathParams.find("filename");
    if (it == ctx.pathParams.end()) {
        ctx.respond(HttpResponse::badRequest("Missing filename"));
        return;
    }

    std::string filePath = FileUtil::sanitizePath(
        "/avatars/" + it->second, storagePath);
    if (filePath.empty()) {
        ctx.respond(HttpResponse::forbidden());
        return;
    }

    if (!std::filesystem::exists(filePath) ||
        !std::filesystem::is_regular_file(filePath)) {
        ctx.respond(HttpResponse::notFound("Avatar not found"));
        return;
    }

    std::string mimeType = FileUtil::getMimeType(filePath);
    auto fileSize = std::filesystem::file_size(filePath);

    std::ifstream file(filePath, std::ios::binary);
    if (!file) {
        ctx.respond(HttpResponse::serverError("Failed to read avatar"));
        return;
    }

    std::string body(static_cast<size_t>(fileSize), '\0');
    file.read(body.data(), static_cast<std::streamsize>(fileSize));
    if (file.bad() || file.gcount() != static_cast<std::streamsize>(fileSize)) {
        ctx.respond(HttpResponse::serverError("Failed to read avatar file"));
        return;
    }

    auto response = HttpResponse::fileContent(body, mimeType);
    response.setHeader("Cache-Control", "public, max-age=" + std::to_string(constants::AVATAR_CACHE_MAX_AGE_SECONDS));
    ctx.respond(std::move(response));
}

void registerRoutes(Router& router, const Config& config, AppContext& appCtx) {
    router.use(LoggingMiddleware);
    // Audit S-03: games_origin counts only with its own listener (games_listen_port).
    const std::string gamesOrigin =
        config.getInt("games_listen_port", 0) > 0 ? gamesOriginFromConfig(config) : "";
    if (config.getInt("games_listen_port", 0) > 0 && gamesOrigin.empty()) {
        Logger::error("general", "games_listen_port is set but games_origin is not: the play page "
                      "can't reach the games", {});
    }
    router.use(makeSecurityHeadersMiddleware(hstsValueFromConfig(config), gamesOrigin,
                                             allowedOrigins(config)));
    // Trusted reverse-proxy IPs (comma-separated). Empty = trust nothing, so
    // X-Forwarded-For is ignored and the socket peer is used (safe default).
    std::vector<std::string> trustedProxies;
    {
        std::string raw = config.get("trusted_proxies");
        size_t start = 0;
        while (start <= raw.size()) {
            size_t comma = raw.find(',', start);
            std::string part = StringUtil::trim(
                raw.substr(start, comma == std::string::npos ? std::string::npos : comma - start));
            if (!part.empty()) trustedProxies.push_back(part);
            if (comma == std::string::npos) break;
            start = comma + 1;
        }
    }

    router.use(makeCorsMiddleware(allowedOrigins(config)));
    if (appCtx.generalRateLimiter) {
        router.use(makeRateLimitMiddleware(*appCtx.generalRateLimiter, trustedProxies));
    }
    router.use(JsonBodyMiddleware);

    std::string frontendDist = config.get("frontend_dist_path", "../../frontend/dist");

    router.setFallback([frontendDist](RequestContext& ctx) {
        StaticFileHandler::serve(ctx, frontendDist);
    });

    // Public download folder for phone APK builds (tailnet only; see DownloadsHandler.h).
    std::string downloadsDir = config.get("downloads_path", "");
    router.get("/downloads", [downloadsDir](RequestContext& ctx) {
        DownloadsHandler::serveListing(ctx, downloadsDir);
    });
    router.get("/downloads/:name", [downloadsDir](RequestContext& ctx) {
        DownloadsHandler::serveFile(ctx, downloadsDir, ctx.pathParams["name"]);
    });

    // E7: the same DB probe as /readyz (one SELECT 1 through the pool); 503 when it fails,
    // so a health check (deploy.sh, a monitor) sees an outage. isConnected() only says the
    // pool was built once.
    auto* readiness = appCtx.readinessService.get();
    router.get("/api/health", [readiness](RequestContext& ctx) {
        if (readiness && readiness->checkDb()) {
            ctx.respond(HttpResponse::ok(
                R"({"status":"ok","message":"Server is running","database":"connected"})"));
        } else {
            HttpResponse res = HttpResponse::serviceUnavailable();
            res.setJsonBody(
                R"({"status":"degraded","message":"Database unreachable","database":"error"})");
            ctx.respond(std::move(res));
        }
    });

    // Readiness for the watchdog: DB answers, storage writable, all shipped
    // migrations applied. No auth; never leaks error details (they are logged).
    if (appCtx.readinessService) {
        auto* rs = appCtx.readinessService.get();
        router.get("/readyz", [rs](RequestContext& ctx) {
            // Only the watchdog on this machine asks; anything through a proxy gets 404 (N8).
            if (!isDirectLoopbackRequest(ctx)) {
                ctx.respond(HttpResponse::notFound("Not found"));
                return;
            }
            auto failed = rs->failedChecks();
            JsonValue body = JsonValue::object();
            HttpResponse response;
            if (failed.empty()) {
                body["status"] = "ready";
                response = HttpResponse::ok(Json::serialize(body));
            } else {
                body["status"] = "not_ready";
                body["failed"] = failed;
                response = HttpResponse::serviceUnavailable();
                response.setJsonBody(Json::serialize(body));
            }
            response.setHeader("Cache-Control", "no-store");
            ctx.respond(std::move(response));
        });
    }

    // WebSocket upgrade route (no middleware: checks Origin and its own token, see WebSocketManager::handleUpgrade)
    if (appCtx.wsManager) {
        auto* wsMgr = appCtx.wsManager.get();
        router.get("/ws", [wsMgr](RequestContext& ctx) {
            wsMgr->handleUpgrade(ctx);
        });
    }

    if (appCtx.userController) {
        auto* uc = appCtx.userController.get();
        auto* ic = appCtx.inviteController.get();
        auto* ac = appCtx.activityController.get();
        auto& authSvc = *appCtx.authService;
        auto rateLimitMw = makeRateLimitMiddleware(*appCtx.authRateLimiter, trustedProxies);

        router.post("/api/v1/auth/signup", {rateLimitMw}, [uc](RequestContext& ctx) {
            uc->signup(ctx);
        });
        auto* securityAlerts = appCtx.securityAlertService.get();
        router.post("/api/v1/auth/login", {rateLimitMw}, [uc, securityAlerts](RequestContext& ctx) {
            uc->login(ctx);
            if (!securityAlerts) return;
            // Feed the security alerts (memory only). 429 = a per-account lockout
            // answered by the handler; the rate limiter's own 429 never gets here.
            // The password check runs off the loop (audit A-18), so wait for the answer.
            whenAnswered(ctx, [securityAlerts](RequestContext& c) {
                const auto now = static_cast<int64_t>(std::time(nullptr));
                const std::string& ip = c.clientIp;  // set by rateLimitMw (honours trusted_proxies)
                if (c.responseStatus == 401 || c.responseStatus == 429) {
                    securityAlerts->recordLoginFailure(ip, now);
                } else if (c.responseStatus == 200) {
                    securityAlerts->recordLoginSuccess(ip, now);
                }
            });
        });

        // Login JWT on every route; an API token only where a scope is named (D-17).
        ApiTokenAuth tokenAuth{appCtx.apiTokenService.get(), appCtx.tokenRateLimiter.get()};
        auto authMw = makeAuthMiddleware(authSvc, tokenAuth);
        auto notesReadMw = makeAuthMiddleware(authSvc, tokenAuth, ApiTokenService::SCOPE_NOTES_READ);
        auto inboxWriteMw = makeAuthMiddleware(authSvc, tokenAuth, ApiTokenService::SCOPE_INBOX_WRITE);
        // two_step_required_for_admins (default off; on in the deploy configs): admin
        // routes refuse an admin until they have turned two-step login on.
        auto adminMw = makeAdminMiddleware(authSvc, config.getBool("two_step_required_for_admins", false));

        // Intentionally unauthenticated: the HttpOnly refresh_token cookie is the credential.
        // Requiring a Bearer token would defeat the purpose (the access token may be expired).
        router.post("/api/v1/auth/refresh", {rateLimitMw}, [uc](RequestContext& ctx) {
            uc->refresh(ctx);
        });
        router.post("/api/v1/auth/logout", {authMw}, [uc](RequestContext& ctx) {
            uc->logout(ctx);
        });
        // Two-step login (public-Forge L3): step 2 of login, then my settings.
        // Step 2 has no Bearer token yet: the two_step_token in the body is the credential.
        router.post("/api/v1/auth/login/two-step", {rateLimitMw}, [uc, securityAlerts](RequestContext& ctx) {
            uc->loginTwoStep(ctx);
            if (!securityAlerts) return;
            // Wrong two-step codes count as failed sign-ins for the alerts too (L7 ask).
            whenAnswered(ctx, [securityAlerts](RequestContext& c) {
                const auto now = static_cast<int64_t>(std::time(nullptr));
                if (c.responseStatus == 401 || c.responseStatus == 429) {
                    securityAlerts->recordLoginFailure(c.clientIp, now);
                } else if (c.responseStatus == 200) {
                    securityAlerts->recordLoginSuccess(c.clientIp, now);
                }
            });
        });
        router.get("/api/v1/users/me/two-step", {authMw}, [uc](RequestContext& ctx) {
            uc->twoStepStatus(ctx);
        });
        router.post("/api/v1/users/me/two-step/setup", {authMw, rateLimitMw}, [uc](RequestContext& ctx) {
            uc->twoStepSetup(ctx);
        });
        router.post("/api/v1/users/me/two-step/enable", {authMw, rateLimitMw}, [uc](RequestContext& ctx) {
            uc->twoStepEnable(ctx);
        });
        router.post("/api/v1/users/me/two-step/disable", {authMw, rateLimitMw}, [uc](RequestContext& ctx) {
            uc->twoStepDisable(ctx);
        });
        router.post("/api/v1/users/me/two-step/recovery-codes", {authMw, rateLimitMw},
                    [uc](RequestContext& ctx) { uc->twoStepRecoveryCodes(ctx); });
        router.post("/api/v1/users/me/sessions/revoke-all", {authMw}, [uc](RequestContext& ctx) {
            uc->revokeMySessions(ctx);
        });

        // Profile endpoints
        router.get("/api/v1/users/me", {authMw}, [uc](RequestContext& ctx) {
            uc->getMe(ctx);
        });
        router.put("/api/v1/users/me", {authMw}, [uc](RequestContext& ctx) {
            uc->updateMe(ctx);
        });
        router.put("/api/v1/users/me/password", {authMw, rateLimitMw}, [uc](RequestContext& ctx) {
            uc->changePassword(ctx);
        });
        // User search (auth required, for sharing UI) — must be before :id
        router.get("/api/v1/users/search", {authMw}, [uc](RequestContext& ctx) {
            uc->searchUsers(ctx);
        });
        router.get("/api/v1/users/:id", {authMw}, [uc](RequestContext& ctx) {
            uc->getPublicProfile(ctx);
        });

        // Avatar upload (auth required)
        router.post("/api/v1/users/me/avatar", {authMw}, [uc](RequestContext& ctx) {
            uc->uploadAvatar(ctx);
        });

        // Avatar serving (public)
        std::string storagePath = config.get("storage_path", "./storage");
        router.get("/storage/avatars/:filename", [storagePath](RequestContext& ctx) {
            serveAvatar(ctx, storagePath);
        });

        // File management endpoints (auth required)
        if (appCtx.fileController) {
            auto* fc = appCtx.fileController.get();

            router.post("/api/v1/files/upload", {authMw}, [fc](RequestContext& ctx) {
                fc->upload(ctx);
            });
            router.get("/api/v1/files", {authMw}, [fc](RequestContext& ctx) {
                fc->list(ctx);
            });
            router.get("/api/v1/files/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->getMeta(ctx);
            });
            router.get("/api/v1/files/:id/download", {authMw}, [fc](RequestContext& ctx) {
                fc->download(ctx);
            });
            router.del("/api/v1/files/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->remove(ctx);
            });

            // Chunked upload endpoints
            router.post("/api/v1/files/upload/init", {authMw}, [fc](RequestContext& ctx) {
                fc->initChunkedUpload(ctx);
            });
            router.post("/api/v1/files/upload/:upload_id/chunk", {authMw}, [fc](RequestContext& ctx) {
                fc->uploadChunk(ctx);
            });
            router.get("/api/v1/files/upload/:upload_id/status", {authMw}, [fc](RequestContext& ctx) {
                fc->getUploadStatus(ctx);
            });
            router.post("/api/v1/files/upload/:upload_id/complete", {authMw}, [fc](RequestContext& ctx) {
                fc->completeChunkedUpload(ctx);
            });

            // File move (PATCH)
            router.patch("/api/v1/files/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->moveFile(ctx);
            });

            // Folder endpoints
            router.post("/api/v1/folders", {authMw}, [fc](RequestContext& ctx) {
                fc->createFolder(ctx);
            });
            router.get("/api/v1/folders", {authMw}, [fc](RequestContext& ctx) {
                fc->listRootFolders(ctx);
            });
            router.get("/api/v1/folders/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->getFolder(ctx);
            });
            router.put("/api/v1/folders/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->updateFolder(ctx);
            });
            router.del("/api/v1/folders/:id", {authMw}, [fc](RequestContext& ctx) {
                fc->deleteFolder(ctx);
            });

            // Folder sharing endpoints
            router.post("/api/v1/folders/:id/share", {authMw}, [fc](RequestContext& ctx) {
                fc->shareFolder(ctx);
            });
            router.put("/api/v1/folders/:id/permissions", {authMw}, [fc](RequestContext& ctx) {
                fc->updateFolderPermission(ctx);
            });
            router.del("/api/v1/folders/:id/share/:user_id", {authMw}, [fc](RequestContext& ctx) {
                fc->removeFolderShare(ctx);
            });
            router.get("/api/v1/folders/:id/shares", {authMw}, [fc](RequestContext& ctx) {
                fc->getFolderShares(ctx);
            });

            // File versioning endpoints
            router.get("/api/v1/files/:id/versions", {authMw}, [fc](RequestContext& ctx) {
                fc->getVersionHistory(ctx);
            });
            router.post("/api/v1/files/:id/restore", {authMw}, [fc](RequestContext& ctx) {
                fc->restoreVersion(ctx);
            });

            // Share link endpoints
            router.post("/api/v1/files/:id/share", {authMw}, [fc](RequestContext& ctx) {
                fc->createShare(ctx);
            });
            router.del("/api/v1/files/:id/share", {authMw}, [fc](RequestContext& ctx) {
                fc->revokeShares(ctx);
            });
            router.put("/api/v1/files/:id/guest-shareable", {authMw}, [fc](RequestContext& ctx) {
                fc->setGuestShareable(ctx);
            });
            router.put("/api/v1/folders/:id/guest-shareable", {authMw}, [fc](RequestContext& ctx) {
                fc->setFolderGuestShareable(ctx);
            });
            router.get("/api/v1/files/shared/:token", [fc](RequestContext& ctx) {
                fc->downloadShared(ctx);
            });
        }

        // Media endpoints (auth required)
        if (appCtx.mediaController) {
            auto* mc = appCtx.mediaController.get();
            router.get("/api/v1/media/tracks", {authMw}, [mc](RequestContext& ctx) {
                mc->listTracks(ctx);
            });
            router.get("/api/v1/media/:id/stream", {authMw}, [mc](RequestContext& ctx) {
                mc->stream(ctx);
            });
            router.get("/api/v1/media/:id/metadata", {authMw}, [mc](RequestContext& ctx) {
                mc->getMetadata(ctx);
            });
            router.get("/api/v1/media/:id/cover", {authMw}, [mc](RequestContext& ctx) {
                mc->getCoverArt(ctx);
            });
            router.get("/api/v1/media/:id/visual", {authMw}, [mc](RequestContext& ctx) {
                mc->getVisual(ctx);
            });

            // Playlist endpoints
            router.get("/api/v1/playlists", {authMw}, [mc](RequestContext& ctx) {
                mc->listPlaylists(ctx);
            });
            router.post("/api/v1/playlists", {authMw}, [mc](RequestContext& ctx) {
                mc->createPlaylist(ctx);
            });
            router.get("/api/v1/playlists/:id", {authMw}, [mc](RequestContext& ctx) {
                mc->getPlaylist(ctx);
            });
            router.put("/api/v1/playlists/:id", {authMw}, [mc](RequestContext& ctx) {
                mc->updatePlaylist(ctx);
            });
            router.del("/api/v1/playlists/:id", {authMw}, [mc](RequestContext& ctx) {
                mc->deletePlaylist(ctx);
            });
            router.post("/api/v1/playlists/:id/tracks", {authMw}, [mc](RequestContext& ctx) {
                mc->addTrack(ctx);
            });
            router.del("/api/v1/playlists/:id/tracks/:file_id", {authMw}, [mc](RequestContext& ctx) {
                mc->removeTrack(ctx);
            });
        }

        // Image thumbnail + metadata endpoints (auth required)
        if (appCtx.imageController) {
            auto* imgc = appCtx.imageController.get();
            router.get("/api/v1/files/:id/thumbnail", {authMw}, [imgc](RequestContext& ctx) {
                imgc->getThumbnail(ctx);
            });
            router.get("/api/v1/files/:id/image-meta", {authMw}, [imgc](RequestContext& ctx) {
                imgc->getImageMeta(ctx);
            });
            router.get("/api/v1/images", {authMw}, [imgc](RequestContext& ctx) {
                imgc->listImages(ctx);
            });
        }

        // Notification endpoints (auth required)
        if (appCtx.notificationController) {
            auto* nc = appCtx.notificationController.get();

            // Static routes MUST be registered before parameterized /:id routes
            router.get("/api/v1/notifications/count", {authMw}, [nc](RequestContext& ctx) {
                nc->count(ctx);
            });
            router.get("/api/v1/notifications/preferences", {authMw}, [nc](RequestContext& ctx) {
                nc->getPreferences(ctx);
            });
            router.put("/api/v1/notifications/read-all", {authMw}, [nc](RequestContext& ctx) {
                nc->markAllRead(ctx);
            });
            router.get("/api/v1/notifications", {authMw}, [nc](RequestContext& ctx) {
                nc->list(ctx);
            });
            router.put("/api/v1/notifications/:id/read", {authMw}, [nc](RequestContext& ctx) {
                nc->markRead(ctx);
            });
            router.put("/api/v1/notifications/preferences", {authMw}, [nc](RequestContext& ctx) {
                nc->updatePreferences(ctx);
            });
        }

        // Search endpoint (auth required)
        if (appCtx.projectController) {
            auto* pc = appCtx.projectController.get();
            router.get("/api/v1/search", {notesReadMw}, [pc](RequestContext& ctx) {
                pc->search(ctx);
            });
        }

        // Project endpoints (auth required)
        if (appCtx.projectController) {
            auto* pc = appCtx.projectController.get();

            router.get("/api/v1/projects", {authMw}, [pc](RequestContext& ctx) {
                pc->list(ctx);
            });
            router.post("/api/v1/projects", {authMw}, [pc](RequestContext& ctx) {
                pc->create(ctx);
            });
            // GitHub integration routes — must be before :id
            router.get("/api/v1/projects/:id/readme", {authMw}, [pc](RequestContext& ctx) {
                pc->getReadme(ctx);
            });
            router.get("/api/v1/projects/:id/github-stats", {authMw}, [pc](RequestContext& ctx) {
                pc->getRepoStats(ctx);
            });
            router.get("/api/v1/projects/:id/activity", {authMw}, [pc](RequestContext& ctx) {
                pc->getActivity(ctx);
            });
            router.get("/api/v1/projects/:id", {authMw}, [pc](RequestContext& ctx) {
                pc->get(ctx);
            });
            router.put("/api/v1/projects/:id", {authMw}, [pc](RequestContext& ctx) {
                pc->update(ctx);
            });
            router.del("/api/v1/projects/:id", {authMw}, [pc](RequestContext& ctx) {
                pc->remove(ctx);
            });
            router.put("/api/v1/projects/:id/featured", {authMw}, [pc](RequestContext& ctx) {
                pc->toggleFeatured(ctx);
            });
            router.get("/api/v1/projects/:id/cover", {authMw}, [pc](RequestContext& ctx) {
                pc->getCover(ctx);
            });
            router.put("/api/v1/projects/:id/cover", {authMw}, [pc](RequestContext& ctx) {
                pc->setCoverImage(ctx);
            });
            router.post("/api/v1/projects/:id/files", {authMw}, [pc](RequestContext& ctx) {
                pc->attachFile(ctx);
            });
            router.del("/api/v1/projects/:id/files/:file_id", {authMw}, [pc](RequestContext& ctx) {
                pc->detachFile(ctx);
            });
        }

        // Assistant endpoints (auth required; skills run as the caller)
        if (appCtx.assistantController) {
            auto* asc = appCtx.assistantController.get();
            router.post("/api/v1/assistant", {authMw}, [asc](RequestContext& ctx) { asc->ask(ctx); });
            router.get("/api/v1/assistant/jobs/:id", {authMw},
                       [asc](RequestContext& ctx) { asc->job(ctx); });
            router.post("/api/v1/assistant/confirm", {authMw},
                        [asc](RequestContext& ctx) { asc->confirm(ctx); });
            router.get("/api/v1/assistant/usage", {authMw},
                       [asc](RequestContext& ctx) { asc->usage(ctx); });
            router.get("/api/v1/assistant/usage/summary", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->usageSummary(ctx); });
            router.post("/api/v1/assistant/feedback", {authMw},
                        [asc](RequestContext& ctx) { asc->feedback(ctx); });
            router.get("/api/v1/assistant/settings", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->settings(ctx); });
            router.get("/api/v1/assistant/local-models", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->localModels(ctx); });
            router.put("/api/v1/assistant/settings", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->updateSettings(ctx); });
            // Storage map for where_is (admins edit it on /assistant/settings).
            router.get("/api/v1/assistant/storage-map", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->storageMap(ctx); });
            router.get("/api/v1/assistant/storage-map/browse", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->browseFolders(ctx); });
            router.put("/api/v1/assistant/storage-map", {authMw, adminMw},
                       [asc](RequestContext& ctx) { asc->updateStorageMap(ctx); });
            // Saved conversations (owner scoped).
            router.get("/api/v1/assistant/conversations", {authMw},
                       [asc](RequestContext& ctx) { asc->listConversations(ctx); });
            router.post("/api/v1/assistant/conversations", {authMw},
                        [asc](RequestContext& ctx) { asc->createConversation(ctx); });
            router.get("/api/v1/assistant/conversations/:id/messages", {authMw},
                       [asc](RequestContext& ctx) { asc->conversationMessages(ctx); });
            router.patch("/api/v1/assistant/conversations/:id", {authMw},
                         [asc](RequestContext& ctx) { asc->updateConversation(ctx); });
            router.del("/api/v1/assistant/conversations/:id", {authMw},
                       [asc](RequestContext& ctx) { asc->deleteConversation(ctx); });
        }

        // Note endpoints (auth required; notes are private + owner-scoped)
        if (appCtx.noteController) {
            auto* nc = appCtx.noteController.get();
            router.get("/api/v1/notes", {notesReadMw}, [nc](RequestContext& ctx) { nc->list(ctx); });
            router.post("/api/v1/notes", {inboxWriteMw}, [nc](RequestContext& ctx) { nc->create(ctx); });
            router.get("/api/v1/notes/inbox/count", {notesReadMw}, [nc](RequestContext& ctx) { nc->inboxCount(ctx); });
            router.get("/api/v1/tags", {notesReadMw}, [nc](RequestContext& ctx) { nc->listTags(ctx); });
            router.get("/api/v1/notes/:id", {notesReadMw}, [nc](RequestContext& ctx) { nc->get(ctx); });
            router.put("/api/v1/notes/:id", {authMw}, [nc](RequestContext& ctx) { nc->update(ctx); });
            router.del("/api/v1/notes/:id", {authMw}, [nc](RequestContext& ctx) { nc->remove(ctx); });
        }

        // Briefs import: run one check now (admin only, no API-token scope; AC-59).
        if (appCtx.automationController) {
            auto* atc = appCtx.automationController.get();
            router.post("/api/v1/admin/automation/check", {authMw, adminMw},
                        [atc](RequestContext& ctx) { atc->check(ctx); });
        }

        // Event endpoints (auth required; events are private + owner-scoped).
        // `/instances` MUST be registered before `/:id` or `:id` captures "instances".
        if (appCtx.eventController) {
            auto* ec = appCtx.eventController.get();
            router.get("/api/v1/events/instances", {authMw}, [ec](RequestContext& ctx) { ec->instances(ctx); });
            router.get("/api/v1/events", {authMw}, [ec](RequestContext& ctx) { ec->list(ctx); });
            router.post("/api/v1/events", {authMw}, [ec](RequestContext& ctx) { ec->create(ctx); });
            router.get("/api/v1/events/:id", {authMw}, [ec](RequestContext& ctx) { ec->get(ctx); });
            router.put("/api/v1/events/:id", {authMw}, [ec](RequestContext& ctx) { ec->update(ctx); });
            router.del("/api/v1/events/:id", {authMw}, [ec](RequestContext& ctx) { ec->remove(ctx); });
        }

        // Event reminder endpoints (auth required; owner-scoped via the parent event). The
        // ":id/reminders" paths have more segments than "/events/:id" so the router won't confuse them.
        if (appCtx.reminderController) {
            auto* rc = appCtx.reminderController.get();
            router.get("/api/v1/events/:id/reminders", {authMw}, [rc](RequestContext& ctx) { rc->get(ctx); });
            router.put("/api/v1/events/:id/reminders", {authMw}, [rc](RequestContext& ctx) { rc->set(ctx); });
        }

        // Dashboard widget endpoints (auth required)
        if (appCtx.dashboardController) {
            auto* dc = appCtx.dashboardController.get();
            router.get("/api/v1/dashboard/widgets", {authMw}, [dc](RequestContext& ctx) { dc->getWidgets(ctx); });
            router.put("/api/v1/dashboard/widgets", {authMw}, [dc](RequestContext& ctx) { dc->saveWidgets(ctx); });

            // Weather
            router.get("/api/v1/dashboard/weather", {authMw}, [dc](RequestContext& ctx) { dc->getWeather(ctx); });

            // Exchange rate (Bank of Canada), any signed-in user
            router.get("/api/v1/dashboard/fx", {authMw}, [dc](RequestContext& ctx) { dc->getFxRate(ctx); });

            // Automation state (Focus Projects): automation owner only (service checks).
            // The old GET /dashboard/todos alias was removed in M-32; to-dos live at /api/v1/todos.
            router.get("/api/v1/dashboard/focus-projects", {authMw}, [dc](RequestContext& ctx) { dc->getFocusProjects(ctx); });

            // RSS feeds
            router.get("/api/v1/dashboard/rss", {authMw}, [dc](RequestContext& ctx) { dc->getRSSFeeds(ctx); });
            router.post("/api/v1/dashboard/rss", {authMw}, [dc](RequestContext& ctx) { dc->addRSSFeed(ctx); });
            router.del("/api/v1/dashboard/rss/:id", {authMw}, [dc](RequestContext& ctx) { dc->removeRSSFeed(ctx); });

            // Stats
            // Server CPU/memory/disk/backup: admins only (audit, from L4).
            router.get("/api/v1/dashboard/stats", {authMw, adminMw}, [dc](RequestContext& ctx) { dc->getStats(ctx); });

            // Admin config
            router.get("/api/v1/admin/config", {authMw, adminMw}, [dc](RequestContext& ctx) { dc->getConfig(ctx); });
            router.put("/api/v1/admin/config", {authMw, adminMw}, [dc](RequestContext& ctx) { dc->updateConfig(ctx); });

            // Exchange rates, many series at once (D-47), any signed-in user
            router.get("/api/v1/dashboard/fx/batch", {authMw}, [dc](RequestContext& ctx) { dc->getFxRates(ctx); });
        }

        // Profile by username. Login required since public-Forge N1 (no username
        // probing from outside); the /public/ path stays for the web /u/:username page.
        // The projects route must be before :username.
        router.get("/api/v1/public/users/:username/projects", {authMw}, [uc](RequestContext& ctx) {
            uc->getPublicProfileProjects(ctx);
        });
        router.get("/api/v1/public/users/:username/showcase", {authMw}, [uc](RequestContext& ctx) {
            uc->getPublicShowcaseProjects(ctx);
        });
        router.get("/api/v1/public/users/:username", {authMw}, [uc](RequestContext& ctx) {
            uc->getPublicProfileByUsername(ctx);
        });

        // Activity endpoints (auth required)
        router.get("/api/v1/users/:id/activity", {authMw}, [ac](RequestContext& ctx) {
            ac->getUserActivity(ctx);
        });
        router.get("/api/v1/activity", {authMw}, [ac](RequestContext& ctx) {
            ac->getGlobalActivity(ctx);
        });

        // Admin endpoints
        router.del("/api/v1/admin/users/:id/two-step", {authMw, adminMw}, [uc](RequestContext& ctx) {
            uc->adminResetTwoStep(ctx);
        });
        router.post("/api/v1/admin/users/:id/sessions/revoke", {authMw, adminMw},
                    [uc](RequestContext& ctx) { uc->adminRevokeUserSessions(ctx); });
        router.post("/api/v1/admin/sessions/revoke-all", {authMw, adminMw},
                    [uc](RequestContext& ctx) { uc->adminRevokeAllSessions(ctx); });

        // Audit S-01: review and approve a new version of the automation repo's todos.py
        // (Settings card). Approval needs the admin's password and a two-step code.
        if (appCtx.todoSyncService && appCtx.todoSyncService->writable()) {
            auto* tss = appCtx.todoSyncService.get();
            const std::string automationRepo = config.get("automation_repo", "");
            router.get("/api/v1/admin/todo-sync/review", {authMw, adminMw},
                       [tss, automationRepo](RequestContext& ctx) {
                JsonValue body;
                auto review = tss->pendingReview();
                if (!review) {
                    body["review"] = nullptr;
                } else {
                    body["review"] = {{"sha256", review->sha256},
                                      {"commit", review->commit.empty() ? JsonValue(nullptr)
                                                                        : JsonValue(review->commit)},
                                      {"seen_at", review->seenAt}};
                    body["review"]["commit_url"] =
                        review->commit.empty() || automationRepo.empty()
                            ? JsonValue(nullptr)
                            : JsonValue("https://github.com/" + automationRepo + "/commit/" +
                                        review->commit);
                }
                ctx.respond(HttpResponse::ok(body.dump()));
            });
            router.post("/api/v1/admin/todo-sync/approve", {authMw, adminMw, rateLimitMw},
                        [uc, tss](RequestContext& ctx) {
                if (!ctx.parsedBody || !ctx.parsedBody->is_object() ||
                    !ctx.parsedBody->contains("sha256") || !(*ctx.parsedBody)["sha256"].is_string()) {
                    ctx.respond(HttpResponse::badRequest("sha256 is required"));
                    return;
                }
                uc->withPasswordAndTwoStep(ctx, [tss](RequestContext& c) {
                    auto r = tss->approveScript(c.userId, (*c.parsedBody)["sha256"].get<std::string>());
                    if (r.isErr()) {
                        c.respond(mapServiceError(r.error()));
                        return;
                    }
                    c.respond(HttpResponse::noContent());
                });
            });
        }
        router.get("/api/v1/admin/users", {authMw, adminMw}, [uc](RequestContext& ctx) {
            uc->listUsers(ctx);
        });
        router.put("/api/v1/admin/users/:id", {authMw, adminMw}, [uc](RequestContext& ctx) {
            uc->updateUser(ctx);
        });
        router.del("/api/v1/admin/users/:id", {authMw, adminMw}, [uc](RequestContext& ctx) {
            uc->deleteUser(ctx);
        });

        // Chat endpoints (auth required)
        if (appCtx.chatController) {
            auto* cc = appCtx.chatController.get();
            router.post("/api/v1/chat/channels", {authMw}, [cc](RequestContext& ctx) {
                cc->createChannel(ctx);
            });
            router.get("/api/v1/chat/channels", {authMw}, [cc](RequestContext& ctx) {
                cc->listChannels(ctx);
            });
            router.get("/api/v1/chat/channels/discover", {authMw}, [cc](RequestContext& ctx) {
                cc->listPublicChannels(ctx);
            });
            router.get("/api/v1/chat/channels/:id", {authMw}, [cc](RequestContext& ctx) {
                cc->getChannel(ctx);
            });
            router.put("/api/v1/chat/channels/:id", {authMw}, [cc](RequestContext& ctx) {
                cc->updateChannel(ctx);
            });
            router.del("/api/v1/chat/channels/:id", {authMw}, [cc](RequestContext& ctx) {
                cc->deleteChannel(ctx);
            });
            router.get("/api/v1/chat/channels/:id/messages", {authMw}, [cc](RequestContext& ctx) {
                cc->listMessages(ctx);
            });
            router.post("/api/v1/chat/channels/:id/messages", {authMw}, [cc](RequestContext& ctx) {
                cc->sendMessage(ctx);
            });
            router.put("/api/v1/chat/channels/:id/messages/:msgId", {authMw}, [cc](RequestContext& ctx) {
                cc->editMessage(ctx);
            });
            router.del("/api/v1/chat/channels/:id/messages/:msgId", {authMw}, [cc](RequestContext& ctx) {
                cc->deleteMessage(ctx);
            });
            router.post("/api/v1/chat/channels/:id/join", {authMw}, [cc](RequestContext& ctx) {
                cc->joinChannel(ctx);
            });
            router.post("/api/v1/chat/channels/:id/leave", {authMw}, [cc](RequestContext& ctx) {
                cc->leaveChannel(ctx);
            });
            router.get("/api/v1/chat/channels/:id/members", {authMw}, [cc](RequestContext& ctx) {
                cc->listMembers(ctx);
            });
            router.post("/api/v1/chat/channels/:id/members", {authMw}, [cc](RequestContext& ctx) {
                cc->addMember(ctx);
            });
            router.del("/api/v1/chat/channels/:id/members/:userId", {authMw}, [cc](RequestContext& ctx) {
                cc->removeMember(ctx);
            });
            router.post("/api/v1/chat/channels/:id/read", {authMw}, [cc](RequestContext& ctx) {
                cc->markRead(ctx);
            });
        }

        // Public invite validation (used by mobile onboarding pre-check; no auth).
        // Rate-limited via the auth bucket because it's an unauthenticated credential lookup.
        router.get("/api/v1/invites/validate", {rateLimitMw}, [ic](RequestContext& ctx) {
            ic->validate(ctx);
        });

        // Invite endpoints (admin only)
        router.post("/api/v1/invites", {authMw, adminMw}, [ic](RequestContext& ctx) {
            ic->create(ctx);
        });
        router.get("/api/v1/invites", {authMw, adminMw}, [ic](RequestContext& ctx) {
            ic->list(ctx);
        });
        router.del("/api/v1/invites/:id", {authMw, adminMw}, [ic](RequestContext& ctx) {
            ic->remove(ctx);
        });

        // Device push token endpoints (any authenticated user).
        if (appCtx.deviceController) {
            auto* dc = appCtx.deviceController.get();
            router.post("/api/v1/devices", {authMw}, [dc](RequestContext& ctx) {
                dc->registerDevice(ctx);
            });
            router.del("/api/v1/devices", {authMw}, [dc](RequestContext& ctx) {
                dc->unregister(ctx);
            });
        }

        // Add from GitHub (F-21, D-46, D-51): look up one named repo, add it on an
        // admin's press. No route lists repos (AC-83).
        if (appCtx.githubImportController) {
            auto* gic = appCtx.githubImportController.get();
            router.get("/api/v1/admin/github/repo", {authMw, adminMw},
                       [gic](RequestContext& ctx) { gic->lookup(ctx); });
            router.post("/api/v1/admin/github/repo/import", {authMw, adminMw},
                        [gic](RequestContext& ctx) { gic->add(ctx); });
        }

        // To-dos (F-27): each signed-in user's own list. The automation owner's changes
        // are queued jobs polled at /todos/jobs/:id (registered before /:id routes).
        if (appCtx.todoController) {
            auto* tc = appCtx.todoController.get();
            router.get("/api/v1/todos", {authMw}, [tc](RequestContext& ctx) { tc->list(ctx); });
            router.post("/api/v1/todos", {authMw}, [tc](RequestContext& ctx) { tc->add(ctx); });
            router.get("/api/v1/todos/jobs/:id", {authMw}, [tc](RequestContext& ctx) { tc->job(ctx); });
            router.post("/api/v1/todos/:id/done", {authMw}, [tc](RequestContext& ctx) { tc->done(ctx); });
            router.post("/api/v1/todos/:id/drop", {authMw}, [tc](RequestContext& ctx) { tc->drop(ctx); });
            router.post("/api/v1/todos/:id/restore", {authMw}, [tc](RequestContext& ctx) { tc->restore(ctx); });
            router.post("/api/v1/todos/:id/undone", {authMw}, [tc](RequestContext& ctx) { tc->undone(ctx); });
            router.post("/api/v1/todos/:id/schedule", {authMw}, [tc](RequestContext& ctx) { tc->schedule(ctx); });
            router.post("/api/v1/todos/:id/unschedule", {authMw}, [tc](RequestContext& ctx) { tc->unschedule(ctx); });
        }

        // Placeholder-cover shades (fix list 54): the caller's own rows only.
        if (appCtx.coverController) {
            auto* cc = appCtx.coverController.get();
            router.get("/api/v1/covers", {authMw}, [cc](RequestContext& ctx) { cc->get(ctx); });
            router.put("/api/v1/covers/:type/:key", {authMw}, [cc](RequestContext& ctx) { cc->set(ctx); });
        }
        // Per-user UI preferences (fix list 59): the caller's own values only.
        if (appCtx.uiPrefsController) {
            auto* upc = appCtx.uiPrefsController.get();
            router.get("/api/v1/me/ui-prefs/:key", {authMw}, [upc](RequestContext& ctx) { upc->get(ctx); });
            router.put("/api/v1/me/ui-prefs/:key", {authMw}, [upc](RequestContext& ctx) { upc->put(ctx); });
        }

        // Game demos (fix list 80). Build files go to the iframe with the games pass
        // cookie, not a Bearer header; the admin routes only queue request files.
        if (appCtx.gamesController) {
            auto* gc = appCtx.gamesController.get();
            const GamesService* gs = appCtx.gamesService.get();
            AuthService* as = appCtx.authService.get();
            router.get("/games/:slug/manifest.json", [gs, as](RequestContext& ctx) {
                GamesHandler::serveManifest(ctx, *gs, *as, ctx.pathParams["slug"]);
            });
            router.get("/games/:slug/b/:commit/:file", [gs, as](RequestContext& ctx) {
                GamesHandler::serveBuildFile(ctx, *gs, *as, ctx.pathParams["slug"],
                                             ctx.pathParams["commit"], ctx.pathParams["file"]);
            });
            router.get("/api/v1/games", {authMw}, [gc](RequestContext& ctx) { gc->list(ctx); });
            // Audit S-03: the pass cookie is set by the start page on the games origin.
            gc->setGamesOrigin(gamesOrigin);
            gc->setStartScriptPath(config.get("frontend_dist_path", "../../frontend/dist") +
                                   "/games-start.js");
            router.get("/games/_forge/start.js", [gc](RequestContext& ctx) { gc->startScript(ctx); });
            router.get("/games/:slug/start", [gc](RequestContext& ctx) { gc->start(ctx); });
            router.get("/api/v1/games/:slug/manifest", {authMw}, [gc](RequestContext& ctx) { gc->manifest(ctx); });
            router.post("/api/v1/games/:slug/ticket", {authMw},
                        [gc](RequestContext& ctx) { gc->ticket(ctx); });
            router.get("/api/v1/games/:slug/builds", {authMw, adminMw},
                       [gc](RequestContext& ctx) { gc->builds(ctx); });
            router.post("/api/v1/games/:slug/rebuild", {authMw, adminMw},
                        [gc](RequestContext& ctx) { gc->rebuild(ctx); });
            router.post("/api/v1/games/:slug/builds/:commit/make-live", {authMw, adminMw},
                        [gc](RequestContext& ctx) { gc->makeLive(ctx); });
            router.post("/api/v1/games/:slug/rollback", {authMw, adminMw},
                        [gc](RequestContext& ctx) { gc->rollback(ctx); });
        }

        // Audit S-04: a library book whose own scripts run opens on the games origin (where
        // kiwix-serve is mapped at /kiwix too), so its scripts can't reach Forge. Empty = none
        // set up: the web reader then runs such a book in an opaque-origin frame.
        router.get("/api/v1/library/frame-origin", {authMw}, [gamesOrigin](RequestContext& ctx) {
            JsonValue body = JsonValue::object();
            body["scripts_origin"] = gamesOrigin.empty() ? JsonValue() : JsonValue(gamesOrigin);
            auto resp = HttpResponse::ok(Json::serialize(body));
            resp.setHeader("Cache-Control", "no-store");
            ctx.respond(std::move(resp));
        });

        // API tokens (Forge Hub F-08): login only, no token scope, so no token
        // can list, create or revoke tokens.
        if (appCtx.apiTokenController) {
            auto* atk = appCtx.apiTokenController.get();
            router.get("/api/v1/tokens", {authMw}, [atk](RequestContext& ctx) { atk->list(ctx); });
            router.post("/api/v1/tokens", {authMw}, [atk](RequestContext& ctx) { atk->create(ctx); });
            router.del("/api/v1/tokens/:id", {authMw}, [atk](RequestContext& ctx) { atk->revoke(ctx); });
        }
    }
}

} // namespace forge
