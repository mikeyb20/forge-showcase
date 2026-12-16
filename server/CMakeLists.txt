cmake_minimum_required(VERSION 3.16)
project(forge-server VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# ──────────────────────────────────────────────
# Compiler warnings
# ──────────────────────────────────────────────
set(FORGE_WARNINGS
    -Wall
    -Wextra
    -Wpedantic
    -Wshadow
    -Wconversion
    -Wsign-conversion
    -Wnon-virtual-dtor
    -Wold-style-cast
    -Wcast-align
    -Wunused
    -Woverloaded-virtual
    -Wmisleading-indentation
    -Wduplicated-cond
    -Wduplicated-branches
    -Wlogical-op
    -Wnull-dereference
    -Wdouble-promotion
    -Wformat=2
    -Wno-unused-parameter  # Allow unused params in virtual method overrides
)

# ──────────────────────────────────────────────
# Build types
# ──────────────────────────────────────────────
if(CMAKE_BUILD_TYPE STREQUAL "Debug")
    message(STATUS "Debug build: enabling sanitizers")
    set(CMAKE_CXX_FLAGS_DEBUG "${CMAKE_CXX_FLAGS_DEBUG} -g -O0 -fsanitize=address,undefined -fno-omit-frame-pointer")
    set(CMAKE_EXE_LINKER_FLAGS_DEBUG "${CMAKE_EXE_LINKER_FLAGS_DEBUG} -fsanitize=address,undefined")
elseif(CMAKE_BUILD_TYPE STREQUAL "Release")
    message(STATUS "Release build: optimizations enabled")
    set(CMAKE_CXX_FLAGS_RELEASE "${CMAKE_CXX_FLAGS_RELEASE} -O2 -DNDEBUG")
endif()

# ──────────────────────────────────────────────
# Find system libraries
# ──────────────────────────────────────────────
find_package(PkgConfig REQUIRED)

# PostgreSQL (libpq)
pkg_check_modules(LIBPQ REQUIRED libpq)

# libsodium
pkg_check_modules(SODIUM REQUIRED libsodium)

# zlib
find_package(ZLIB REQUIRED)

# libcurl
pkg_check_modules(CURL REQUIRED libcurl)

# pthreads
find_package(Threads REQUIRED)

# ──────────────────────────────────────────────
# Fetch third-party header-only libraries
# ──────────────────────────────────────────────
include(FetchContent)

FetchContent_Declare(
    json
    GIT_REPOSITORY https://github.com/nlohmann/json.git
    GIT_TAG        v3.11.3
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(json)

FetchContent_Declare(
    Catch2
    GIT_REPOSITORY https://github.com/catchorg/Catch2.git
    GIT_TAG        v3.5.2
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(Catch2)

list(APPEND CMAKE_MODULE_PATH ${Catch2_SOURCE_DIR}/extras)

# ──────────────────────────────────────────────
# Library sources (shared by server and tests)
# ──────────────────────────────────────────────
set(LIB_SOURCES
    src/api/ActivityController.cpp
    src/api/ApiTokenController.cpp
    src/api/AssistantController.cpp
    src/api/AutomationController.cpp
    src/api/ChatController.cpp
    src/api/DashboardController.cpp
    src/api/DeviceController.cpp
    src/api/FileController.cpp
    src/api/ImageController.cpp
    src/api/InviteController.cpp
    src/api/MediaController.cpp
    src/api/NoteController.cpp
    src/api/EventController.cpp
    src/api/GithubImportController.cpp
    src/api/ReminderController.cpp
    src/api/CoverController.cpp
    src/api/UiPrefsController.cpp
    src/api/GamesController.cpp
    src/api/NotificationController.cpp
    src/api/ProjectController.cpp
    src/api/TodoController.cpp
    src/api/UserController.cpp
    src/api/UserTwoStep.cpp
    src/auth/ApiTokenService.cpp
    src/auth/AuthMiddleware.cpp
    src/auth/AccountCeiling.cpp
    src/auth/AuthService.cpp
    src/auth/LoginLockout.cpp
    src/auth/SessionRevocations.cpp
    src/auth/TwoStepService.cpp
    src/core/AppContext.cpp
    src/core/Connection.cpp
    src/core/FileStream.cpp
    src/core/HttpParser.cpp
    src/core/HttpResponse.cpp
    src/core/LoopQueue.cpp
    src/core/Middleware.cpp
    src/core/RateLimiter.cpp
    src/core/Router.cpp
    src/core/Server.cpp
    src/core/DownloadsHandler.cpp
    src/core/GamesHandler.cpp
    src/core/StaticFileHandler.cpp
    src/core/WebSocket.cpp
    src/db/Database.cpp
    src/db/Migrations.cpp
    src/db/SqlTime.cpp
    src/services/AssistantService.cpp
    src/services/assistant/AnthropicLlmClient.cpp
    src/services/assistant/AssistantSkills.cpp
    src/services/assistant/AssistantUsage.cpp
    src/services/assistant/HubSkills.cpp
    src/services/assistant/HookupSkills.cpp
    src/services/assistant/StorageMap.cpp
    src/services/assistant/LocalModels.cpp
    src/services/assistant/FolderBrowser.cpp
    src/services/assistant/LlmClient.cpp
    src/services/assistant/SkillGroups.cpp
    src/services/assistant/LlmSettings.cpp
    src/services/assistant/SkillRegistry.cpp
    src/services/assistant/SpendLedger.cpp
    src/services/AutomationImportService.cpp
    src/services/AutomationStateService.cpp
    src/services/BackupAlertService.cpp
    src/services/SecurityAlertService.cpp
    src/services/ChatService.cpp
    src/services/ConversationService.cpp
    src/services/DashboardService.cpp
    src/services/ExpoPushProvider.cpp
    src/services/FileService.cpp
    src/services/ImageService.cpp
    src/services/MediaService.cpp
    src/services/NoteService.cpp
    src/services/TagService.cpp
    src/services/EventService.cpp
    src/services/ExchangeRateService.cpp
    src/services/ReminderService.cpp
    src/services/CoverShadeService.cpp
    src/services/UiPrefsService.cpp
    src/services/GamesService.cpp
    src/services/NotificationService.cpp
    src/services/GitHubService.cpp
    src/services/GithubImportService.cpp
    src/services/ProjectActivityService.cpp
    src/services/ProjectService.cpp
    src/services/ReadinessService.cpp
    src/services/RSSService.cpp
    src/services/SchedulerService.cpp
    src/services/SearchService.cpp
    src/services/SystemStatsService.cpp
    src/services/TodoService.cpp
    src/services/AutomationTodoBackend.cpp
    src/services/TodoSyncService.cpp
    src/services/VisualTrackService.cpp
    src/services/WeatherService.cpp
    src/util/BackgroundWorker.cpp
    src/util/HttpClient.cpp
    src/util/Config.cpp
    src/util/CookieUtil.cpp
    src/util/Crypto.cpp
    src/util/StringUtil.cpp
    src/util/Totp.cpp
    src/util/FileUtil.cpp
    src/util/ImageHelper.cpp
    src/util/ImageUtil.cpp
    src/util/Json.cpp
    src/util/Logger.cpp
    src/util/Mp3Duration.cpp
    src/util/MultipartParser.cpp
    src/util/MultipartStream.cpp
    src/util/Process.cpp
    src/util/Recurrence.cpp
    src/util/VisualTrack.cpp
)


# ──────────────────────────────────────────────
# Static library (shared by server and tests)
# ──────────────────────────────────────────────
add_library(forge-lib STATIC ${LIB_SOURCES})

target_include_directories(forge-lib PUBLIC
    ${CMAKE_SOURCE_DIR}/src
    ${LIBPQ_INCLUDE_DIRS}
    ${SODIUM_INCLUDE_DIRS}
    ${CURL_INCLUDE_DIRS}
)

# third_party (stb_image, etc.) marked SYSTEM so its warnings don't pollute our build.
target_include_directories(forge-lib SYSTEM PUBLIC
    ${CMAKE_SOURCE_DIR}/third_party
)

target_link_libraries(forge-lib PUBLIC
    ${LIBPQ_LIBRARIES}
    ${SODIUM_LIBRARIES}
    ${CURL_LIBRARIES}
    ZLIB::ZLIB
    Threads::Threads
    nlohmann_json::nlohmann_json
)

target_compile_options(forge-lib PRIVATE ${FORGE_WARNINGS})

# ──────────────────────────────────────────────
# Image decoding (audit S-07). stb_image runs only in forge-image-helper, the tests and
# the fuzz target. forge-server doesn't link forge-image-decode: it decodes through the
# helper (util/ImageHelper), so an in-process decode can't even link.
# ──────────────────────────────────────────────
add_library(forge-image-decode STATIC src/util/ImageDecode.cpp)
target_include_directories(forge-image-decode PUBLIC ${CMAKE_SOURCE_DIR}/src)
target_include_directories(forge-image-decode SYSTEM PUBLIC ${CMAKE_SOURCE_DIR}/third_party)
target_compile_options(forge-image-decode PRIVATE ${FORGE_WARNINGS})
# Suppress warnings on third-party stb code compiled in ImageDecode.cpp
set_source_files_properties(src/util/ImageDecode.cpp PROPERTIES COMPILE_FLAGS
    "-Wno-old-style-cast -Wno-sign-conversion -Wno-conversion -Wno-double-promotion -Wno-unused-function -Wno-missing-field-initializers"
)

add_executable(forge-image-helper src/image_helper.cpp)
target_link_libraries(forge-image-helper PRIVATE forge-image-decode)
target_compile_options(forge-image-helper PRIVATE ${FORGE_WARNINGS})

# ASAN suppressions hook — compiled directly into each executable (not the
# static lib) so the __lsan_default_options weak symbol isn't stripped.
set(ASAN_SUPPRESSIONS_SRC src/util/AsanSuppressions.cpp)
set(ASAN_SUPPRESSIONS_DEF FORGE_LSAN_SUPP_PATH="${CMAKE_SOURCE_DIR}/lsan.supp")

# ──────────────────────────────────────────────
# Server executable
# ──────────────────────────────────────────────
add_executable(forge-server src/main.cpp ${ASAN_SUPPRESSIONS_SRC})

target_link_libraries(forge-server PRIVATE forge-lib)
# Building forge-server always builds the helper it runs (deploy.sh, run-main.sh, Docker).
add_dependencies(forge-server forge-image-helper)

target_compile_options(forge-server PRIVATE ${FORGE_WARNINGS})
target_compile_definitions(forge-server PRIVATE ${ASAN_SUPPRESSIONS_DEF})

# ──────────────────────────────────────────────
# Test executable
# ──────────────────────────────────────────────
enable_testing()

# Unit tests (no external dependencies)
set(UNIT_TEST_SOURCES
    tests/test_config.cpp
    tests/test_cookie.cpp
    tests/test_sqltime.cpp
    tests/test_logger.cpp
    tests/test_connection.cpp
    tests/test_json.cpp
    tests/test_http_parser.cpp
    tests/test_http_response.cpp
    tests/test_fileutil.cpp
    tests/test_router.cpp
    tests/test_middleware.cpp
    tests/test_crypto.cpp
    tests/test_rate_limiter.cpp
    tests/test_file_service.cpp
    tests/test_websocket.cpp
    tests/test_readiness.cpp
    tests/test_backup_alert.cpp
    tests/test_security_alert.cpp
    tests/test_recurrence.cpp
    tests/test_assistant.cpp
    tests/test_assistant_conversations.cpp
    tests/test_assistant_claude.cpp
    tests/test_assistant_usage.cpp
    tests/test_assistant_routing.cpp
    tests/test_assistant_skills.cpp
    tests/test_assistant_hookups.cpp
    tests/test_assistant_local_models.cpp
    tests/test_assistant_eval.cpp
    tests/test_folder_browser.cpp
    tests/test_weather.cpp
    tests/test_file_stream.cpp
    tests/test_upstream_worker.cpp
    tests/test_rss_worker.cpp
    tests/test_exchange_rate.cpp
    tests/test_process.cpp
)

# Database tests (require PostgreSQL)
set(DB_TEST_SOURCES
    tests/test_database.cpp
    tests/test_migrations.cpp
    tests/test_scheduler.cpp
    tests/test_automation_import.cpp
    tests/test_automation_state.cpp
    tests/test_github_import.cpp
    tests/test_project_activity.cpp
    tests/test_todos.cpp
    tests/test_auth_service.cpp
    tests/test_login_lockout.cpp
    tests/test_off_loop.cpp
    tests/test_two_step.cpp
    tests/test_auth_middleware.cpp
    tests/test_api_tokens.cpp
    tests/test_concurrent.cpp
    tests/test_bootstrap.cpp
    tests/test_assistant_live.cpp
)

# Integration tests (spin up server, require DB + network)
set(INTEGRATION_TEST_SOURCES
    tests/test_server_integration.cpp
    tests/test_edge_cases.cpp
    tests/test_auth_integration.cpp
    tests/test_profile_integration.cpp
    tests/test_multipart.cpp
    tests/test_image_util.cpp
    tests/test_avatar_integration.cpp
    tests/test_activity.cpp
    tests/test_file_integration.cpp
    tests/test_chunked_upload.cpp
    tests/test_chat.cpp
    tests/test_media.cpp
    tests/test_mp3_duration.cpp
    tests/test_visual_track.cpp
    tests/test_image.cpp
    tests/test_playlist.cpp
    tests/test_guest_limits.cpp
    tests/test_notification.cpp
    tests/test_projects.cpp
    tests/test_notes.cpp
    tests/test_events.cpp
    tests/test_reminders.cpp
    tests/test_cover_shades.cpp
    tests/test_ui_prefs.cpp
    tests/test_games.cpp
    tests/test_file_sort.cpp
    tests/test_search.cpp
    tests/test_dashboard.cpp
    tests/test_startup_db.cpp
    tests/test_performance.cpp
    tests/test_security.cpp
    tests/test_invite_controller.cpp
    tests/test_device_controller.cpp
    tests/test_push_service.cpp
)

set(TEST_SOURCES
    ${UNIT_TEST_SOURCES}
    ${DB_TEST_SOURCES}
    ${INTEGRATION_TEST_SOURCES}
)

add_executable(forge-tests ${TEST_SOURCES} ${ASAN_SUPPRESSIONS_SRC})

target_link_libraries(forge-tests PRIVATE
    forge-lib
    forge-image-decode
    Catch2::Catch2WithMain
)
add_dependencies(forge-tests forge-image-helper)

target_compile_options(forge-tests PRIVATE ${FORGE_WARNINGS})
target_compile_definitions(forge-tests PRIVATE
    FORGE_SOURCE_DIR="${CMAKE_SOURCE_DIR}"
    ${ASAN_SUPPRESSIONS_DEF}
)

include(Catch)
catch_discover_tests(forge-tests
    PROPERTIES ENVIRONMENT "LSAN_OPTIONS=suppressions=${CMAKE_SOURCE_DIR}/lsan.supp"
)

# ──────────────────────────────────────────────
# Install
# ──────────────────────────────────────────────
install(TARGETS forge-server forge-image-helper DESTINATION bin)

# ──────────────────────────────────────────────
# libFuzzer harnesses (opt-in; clang only). Security audit lane L6.
#   CC=clang CXX=clang++ cmake -B build-fuzz -DFORGE_FUZZ=ON -DCMAKE_BUILD_TYPE=Debug
#   make -C build-fuzz -j4 fuzz_http_parser fuzz_multipart_stream fuzz_ws_frame fuzz_image_decode
# Runner: scripts/security/fuzz.sh [seconds]
# ──────────────────────────────────────────────
option(FORGE_FUZZ "Build libFuzzer harnesses in server/fuzz" OFF)
if(FORGE_FUZZ)
    foreach(fz fuzz_http_parser fuzz_multipart_stream fuzz_ws_frame fuzz_image_decode)
        add_executable(${fz} fuzz/${fz}.cpp)
        target_link_libraries(${fz} PRIVATE forge-lib forge-image-decode)
        target_compile_options(${fz} PRIVATE -fsanitize=fuzzer)
        target_link_options(${fz} PRIVATE -fsanitize=fuzzer)
    endforeach()
endif()
