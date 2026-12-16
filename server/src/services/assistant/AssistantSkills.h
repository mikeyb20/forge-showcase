#pragma once

#include "SkillRegistry.h"

namespace forge {

class AutomationStateService;
class DashboardService;
class Database;
class EventService;
class ExchangeRateService;
class FileService;
class MediaService;
class NoteService;
class NotificationService;
class ProjectService;
class SearchService;
class StorageMapStore;
class SystemStatsService;
class TodoService;
class WeatherService;

// The services the v1 skills act through. Any may be null; skills that need a missing
// service are simply not registered.
struct AssistantServices {
    NoteService* notes = nullptr;
    EventService* events = nullptr;
    SearchService* search = nullptr;
    NotificationService* notifications = nullptr;
    FileService* files = nullptr;
    // M-26 (F-31, D-68).
    MediaService* media = nullptr;            // play_music
    TodoService* todos = nullptr;             // list_todos, add_todo, done_todo
    ExchangeRateService* rates = nullptr;     // exchange_rate
    ProjectService* projects = nullptr;       // project_status (own Forge projects)
    AutomationStateService* automation = nullptr;  // project_status (owner's focus projects)
    SystemStatsService* stats = nullptr;      // storage_status (admin: drive, last backup)
    Database* db = nullptr;                   // storage_status (the caller's own users row)
    // Fix list 5/6 (HookupSkills.cpp).
    WeatherService* weather = nullptr;        // widget_data weather
    DashboardService* dashboard = nullptr;    // widget_data: the caller's own widget settings
    StorageMapStore* storageMap = nullptr;    // where_is
    // Adds the answer skill (general questions and chat, the model writes the reply). On
    // when a capable hosted model is the preferred one (assistant_provider=claude); a 4B
    // local model stays on picking actions.
    bool generalAnswers = false;
};

// Skill set (docs/assistant.md):
//   read    — help, explain, navigate, answer (generalAnswers only), search, list_events, list_notes, unread_notifications,
//             recent_files; M-26: play_music, music_control, list_todos, exchange_rate, calculate,
//             todays_brief, project_status, storage_status
//   create  — create_note, create_event, mark_notifications_read; M-26: add_todo
//             fix list 5/6: library_search, open_article, search_notes, set_theme, set_font,
//             widget_data, now_playing, where_is, calculator_open
//   confirm — delete_note, delete_event; M-26: done_todo
// Every M-26 skill keeps hub text out of its one-line message (AC-202): clients send messages
// back to the model as history, so what a skill reads stays in `data`.
SkillRegistry buildAssistantSkills(const AssistantServices& services);

// The M-26 skills (HubSkills.cpp), added to the same registry by buildAssistantSkills.
void addHubSkills(SkillRegistry& registry, const AssistantServices& services);

// The fix list 5/6 skills (HookupSkills.cpp): Library, notes search, appearance, widget data,
// storage map, calculator handoff.
void addHookupSkills(SkillRegistry& registry, const AssistantServices& services);

} // namespace forge
