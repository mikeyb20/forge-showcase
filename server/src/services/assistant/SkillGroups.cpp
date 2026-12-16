#include "SkillGroups.h"

#include <unordered_map>

namespace forge {

namespace {

const std::unordered_map<std::string, std::string>& groupTable() {
    static const std::unordered_map<std::string, std::string> table = {
        {"help", "site"},
        {"explain", "site"},
        {"answer", "site"},
        {"navigate", "site"},
        {"search", "site"},
        {"unread_notifications", "site"},
        {"mark_notifications_read", "site"},
        {"list_events", "calendar"},
        {"create_event", "calendar"},
        {"delete_event", "calendar"},
        {"list_notes", "notes"},
        {"create_note", "notes"},
        {"delete_note", "notes"},
        {"search_notes", "notes"},
        {"recent_files", "files"},
        {"storage_status", "files"},
        {"where_is", "files"},
        {"play_music", "music"},
        {"music_control", "music"},
        {"now_playing", "music"},
        {"list_todos", "todos"},
        {"add_todo", "todos"},
        {"done_todo", "todos"},
        {"exchange_rate", "numbers"},
        {"calculate", "numbers"},
        {"calculator_open", "numbers"},
        {"todays_brief", "projects"},
        {"project_status", "projects"},
        {"library_search", "library"},
        {"open_article", "library"},
        {"set_theme", "appearance"},
        {"set_font", "appearance"},
        {"widget_data", "dashboard"},
    };
    return table;
}

} // namespace

const std::vector<SkillGroupInfo>& skillGroups() {
    static const std::vector<SkillGroupInfo> groups = {
        {"site", "Forge itself: going to or opening any page (calendar, music, settings...), "
                 "how-to questions about using Forge (upload, share), what the assistant can do, "
                 "searching everything, notifications, and general questions or chat",
         "Forge: open any page, explain how things work, search everything, check notifications"},
        {"calendar", "Calendar events: what's on today or another day, add an appointment or a "
                     "reminder at a set time, delete events",
         "Calendar: see what's on, add events and reminders, delete events"},
        {"notes", "Notes and bookmarks, including the notes inbox: list, search, write (save an "
                  "idea) or delete the user's notes",
         "Notes: write, find, list and delete your notes"},
        {"files", "Files and storage: recent files, disk space, and where things such as backups "
                  "and library packs are kept on the server",
         "Files: recent files, storage space, and where things are kept"},
        {"music", "Music: play a song, album or playlist; pause, resume, skip; what's playing",
         "Music: play, pause, skip and find songs"},
        {"todos", "To-do list: show it, add an item, mark an item done (\"I finished ...\")",
         "To-dos: see your list, add items, tick them off"},
        {"numbers", "Numbers: arithmetic and math, unit conversion, plotting graphs in the "
                    "Calculator, currency conversion and one currency's rate",
         "Numbers: calculate, convert units and currencies, draw graphs"},
        {"projects", "Projects: today's brief (the daily report), and how any of the user's "
                     "projects is going or its next step, asked by project name",
         "Projects: today's brief and how your projects are going"},
        {"library", "The offline Library (Wikipedia and other books): look up a topic or open "
                    "an article",
         "Library: look up a topic and open articles"},
        {"appearance", "How Forge looks: colour theme, light or dark mode, font",
         "Appearance: change the theme, light or dark mode, and font"},
        {"dashboard", "Dashboard widgets: weather, server CPU and memory, the exchange-rates "
                      "widget, whether the last backup ran",
         "Dashboard: read your widgets, such as the weather and server health"},
    };
    return groups;
}

std::string skillGroupOf(const std::string& skillName) {
    const auto& table = groupTable();
    auto it = table.find(skillName);
    return it == table.end() ? kDefaultSkillGroup : it->second;
}

bool isSkillGroup(const std::string& name) {
    for (const auto& g : skillGroups()) {
        if (g.name == name) return true;
    }
    return false;
}

} // namespace forge
