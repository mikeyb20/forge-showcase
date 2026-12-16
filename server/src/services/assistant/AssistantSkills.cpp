#include "AssistantSkills.h"
#include "SkillGroups.h"
#include "SkillHelpers.h"

#include "../EventService.h"
#include "../FileService.h"
#include "../NoteService.h"
#include "../NotificationService.h"
#include "../SearchService.h"

#include <array>
#include <cctype>
#include <memory>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <optional>

namespace forge {

namespace {

using namespace skills;

constexpr int kMaxAnswerChars = 4000;

// ─── Pages and help topics ──────────────────────────────────

struct Page { const char* key; const char* path; const char* label; };

constexpr std::array<Page, 14> PAGES{{
    {"home", "/", "Dashboard"},
    {"calendar", "/calendar", "Calendar"},
    {"chat", "/chat", "Chat"},
    {"files", "/files", "Files"},
    {"music", "/music", "Music"},
    {"notes", "/notes", "Notes"},
    {"photos", "/photos", "Photos"},
    {"projects", "/projects", "Projects"},
    {"search", "/search", "Search"},
    {"settings", "/settings", "Settings"},
    {"profile", "/profile", "Profile"},
    {"activity", "/activity", "Activity"},
    {"calculator", "/calculator", "Calculator"},
    {"library", "/library/", "Library"},
}};

struct HelpTopic { const char* key; const char* page; const char* text; };

// Short, page-anchored answers. Keep them true to the UI; the client shows the text and a
// button to open `page`.
constexpr std::array<HelpTopic, 13> HELP{{
    {"upload_files", "files",
     "Open Files and press Upload, or drag files onto the page. Big files upload in chunks and "
     "resume if the connection drops."},
    {"share_file", "files",
     "In Files, open a file's menu and choose Share to make a link. Links can expire."},
    {"share_folder", "files",
     "In Files, open a folder's menu to share it with people and pick view or edit access. "
     "Folders shared with you are under Shared with me."},
    {"file_versions", "files",
     "Uploading a file with the same name keeps the old one as a version. Open the file's "
     "versions to download or restore one."},
    {"calendar_events", "calendar",
     "Open Calendar and press New Event. Events can repeat and can have reminders."},
    {"notes", "notes",
     "Open Notes and press New note. Notes are private to you and use Markdown."},
    {"chat", "chat",
     "Open Chat to talk in channels. Join public channels from the channel list; channel "
     "owners manage members."},
    {"music", "music",
     "Open Music to play your audio files and build playlists with New playlist."},
    {"photos", "photos", "Photos shows the images from your Files as a gallery."},
    {"projects", "projects",
     "Projects showcase your work. Press New project, add files and a cover, and feature the "
     "best ones on your public profile."},
    {"library", "library",
     "The Library is the offline knowledge collection (Wikipedia and more). It works even "
     "when the internet is down."},
    {"notifications", "settings",
     "Choose which notifications you get under Settings. The bell shows unread ones."},
    {"account", "settings",
     "Change your password and profile details under Settings and Profile."},
}};

const Page* findPage(const std::string& key) {
    for (const auto& p : PAGES) {
        if (key == p.key) return &p;
    }
    return nullptr;
}

std::vector<std::string> pageKeys() {
    std::vector<std::string> keys;
    for (const auto& p : PAGES) keys.emplace_back(p.key);
    return keys;
}

std::vector<std::string> helpKeys() {
    std::vector<std::string> keys;
    for (const auto& h : HELP) keys.emplace_back(h.key);
    return keys;
}

JsonValue pageJson(const Page& p) {
    return {{"key", p.key}, {"path", p.path}, {"label", p.label}};
}

// ─── Time helpers ───────────────────────────────────────────

std::string utcIso(std::chrono::system_clock::time_point tp) {
    std::time_t t = std::chrono::system_clock::to_time_t(tp);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}

// "YYYY-MM-DDTHH:MM" + minutes → "YYYY-MM-DDTHH:MM:SS" (civil time, no zone math).
std::optional<std::string> addMinutesCivil(const std::string& startLocal, int minutes) {
    std::tm tm{};
    int y = 0, mo = 0, d = 0, h = 0, mi = 0;
    if (std::sscanf(startLocal.c_str(), "%4d-%2d-%2dT%2d:%2d", &y, &mo, &d, &h, &mi) != 5) {
        return std::nullopt;
    }
    tm.tm_year = y - 1900; tm.tm_mon = mo - 1; tm.tm_mday = d;
    tm.tm_hour = h; tm.tm_min = mi + minutes;
    std::time_t t = timegm(&tm);
    std::tm out{};
    gmtime_r(&t, &out);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S", &out);
    return std::string(buf);
}


// Pick the one item in `items` (the user's own list) whose title contains `want`
// (case-insensitive). An exact title match wins over partial ones.
SvcResult<JsonValue> matchByTitle(const JsonValue& items, const std::string& want,
                                  const std::string& what) {
    JsonValue partial = JsonValue::array();
    const std::string w = lowerCase(want);
    for (const auto& it : items) {
        std::string title = lowerCase(it.value("title", std::string()));
        if (title == w) return SvcResult<JsonValue>::ok(it);
        if (title.find(w) != std::string::npos) partial.push_back(it);
    }
    if (partial.empty()) {
        return SvcResult<JsonValue>::err(
            ServiceError::notFound("No " + what + " matches \"" + want + "\""));
    }
    if (partial.size() > 1) {
        std::string names;
        for (const auto& it : partial) {
            if (!names.empty()) names += ", ";
            names += "\"" + it.value("title", std::string()) + "\"";
        }
        return SvcResult<JsonValue>::err(ServiceError::conflict(
            "Several " + what + "s match: " + names + ". Say which one."));
    }
    return SvcResult<JsonValue>::ok(partial[0]);
}

} // namespace

SkillRegistry buildAssistantSkills(const AssistantServices& svc) {
    SkillRegistry reg;
    // Filled after every skill is registered (the registry is returned by value, so the help
    // skill must not point at it).
    auto helpList = std::make_shared<JsonValue>(JsonValue::array());

    // ─── help: the fallback when nothing else fits ──────────
    reg.add(makeSkill("help",
             "Say what the assistant can do. Use when the request fits no other skill.",
             SkillTier::Read, objectSchema(OrderedJson::object()),
             [helpList](const SkillCall&) -> Out {
                 JsonValue legacy = JsonValue::array();
                 for (const auto& g : *helpList) {
                     legacy.push_back({{"skill", g["group"]}, {"description", g["summary"]}});
                 }
                 return done({{"kind", "help"}, {"groups", *helpList},
                              {"skills", std::move(legacy)}},
                             "I can open pages, explain features, search, manage your notes, "
                             "events and to-dos, play music, look up exchange rates, calculate "
                             "and plot, open today's brief and Library articles, change the "
                             "theme, read your widgets, and show project and storage status.");
             }));

    // ─── explain: answers from Forge's own help topics ──────
    reg.add(makeSkill("explain",
             "Explain how to do something in Forge (how-to questions).",
             SkillTier::Read, objectSchema({{"topic", enumOf(helpKeys())}}, {"topic"}),
             [](const SkillCall& c) -> Out {
                 auto key = c.args["topic"].get<std::string>();
                 for (const auto& h : HELP) {
                     if (key != h.key) continue;
                     JsonValue data = {{"kind", "explain"}, {"topic", h.key}, {"text", h.text}};
                     if (const Page* p = findPage(h.page)) data["page"] = pageJson(*p);
                     return done(std::move(data), h.text);
                 }
                 return Out::err(ServiceError::badRequest("Unknown help topic"));
             }));

    // ─── answer: general questions and chat ─────────────────
    if (svc.generalAnswers) {
        reg.add(makeSkill("answer",
                 "Answer a general question or chat when no Forge action fits. Write the full "
                 "reply in text, under 500 words.",
                 SkillTier::Read, objectSchema({{"text", str(kMaxAnswerChars)}}, {"text"}),
                 [](const SkillCall& c) -> Out {
                     auto text = c.args["text"].get<std::string>();
                     return done({{"kind", "answer"}, {"text", text}}, text);
                 }));
    }

    // ─── navigate ───────────────────────────────────────────
    reg.add(makeSkill("navigate", "Open a page of Forge.", SkillTier::Read,
             objectSchema({{"page", enumOf(pageKeys())}}, {"page"}),
             [](const SkillCall& c) -> Out {
                 const Page* p = findPage(c.args["page"].get<std::string>());
                 if (!p) return Out::err(ServiceError::badRequest("Unknown page"));
                 return done({{"kind", "navigate"}, {"page", pageJson(*p)}},
                             std::string("Opening ") + p->label + ".");
             }));

    if (svc.search) {
        auto* search = svc.search;
        reg.add(makeSkill("search",
                 "Search the user's notes, files, projects, chat messages or people.",
                 SkillTier::Read,
                 objectSchema({{"query", str(100)},
                               {"type", enumOf({"all", "notes", "files", "projects", "messages",
                                                "users"})}},
                              {"query", "type"}),
                 [search](const SkillCall& c) -> Out {
                     auto q = c.args["query"].get<std::string>();
                     auto res = search->search(c.userId, q, c.args["type"].get<std::string>(), 10);
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "search"}, {"query", q}, {"results", res.value()}},
                                 "Here's what I found for \"" + q + "\".");
                 }));
    }

    if (svc.events) {
        auto* events = svc.events;
        reg.add(makeSkill("list_events", "List the user's upcoming calendar events for the next N days.",
                 SkillTier::Read,
                 objectSchema({{"days", {{"type", "integer"}, {"minimum", 1}, {"maximum", 31}}}},
                              {"days"}),
                 [events](const SkillCall& c) -> Out {
                     int days = c.args["days"].get<int>();
                     auto now = std::chrono::system_clock::now();
                     auto res = events->listInstances(c.userId, utcIso(now),
                                                      utcIso(now + std::chrono::hours(24 * days)), 20);
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "events"}, {"days", days}, {"events", res.value()}},
                                 "Your events for the next " + std::to_string(days) + " days.");
                 }));

        reg.add(makeSkill("create_event",
                 "Create a calendar event. start_local is YYYY-MM-DDTHH:MM in the user's time.",
                 SkillTier::Create,
                 objectSchema({{"title", str(200)},
                               {"start_local", {{"type", "string"},
                                                {"pattern", "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$"},
                                                {"minLength", 16}, {"maxLength", 16}}},
                               {"duration_minutes",
                                {{"type", "integer"}, {"minimum", 5}, {"maximum", 1440}}},
                               {"all_day", {{"type", "boolean"}}}},
                              {"title", "start_local", "duration_minutes", "all_day"}),
                 [events](const SkillCall& c) -> Out {
                     auto start = c.args["start_local"].get<std::string>();
                     auto end = addMinutesCivil(start, c.args["duration_minutes"].get<int>());
                     if (!end) return Out::err(ServiceError::badRequest("Invalid start time"));
                     JsonValue body = {{"title", c.args["title"]},
                                       {"start_local", start + ":00"},
                                       {"end_local", *end},
                                       {"timezone", c.timezone},
                                       {"all_day", c.args["all_day"]}};
                     auto res = events->createEvent(c.userId, body);
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "event_created"}, {"event", res.value()},
                                  {"page", pageJson(*findPage("calendar"))}},
                                 "Added \"" + c.args["title"].get<std::string>() + "\" to your calendar.");
                 }));

        reg.add(makeSkill("delete_event", "Delete one of the user's calendar events, found by title.",
                 SkillTier::Confirm, objectSchema({{"title", str(200)}}, {"title"}),
                 [events](const SkillCall& c) -> Out {
                     auto res = events->deleteEvent(c.userId, c.args["event_id"].get<int>());
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "deleted"}, {"what", "event"}}, "Event deleted.");
                 },
                 [events](const SkillCall& c) -> Prep {
                     // Match on the user's own events (owner-scoped list).
                     auto res = events->listEvents(c.userId, "", 100);
                     if (res.isErr()) return Prep::err(res.error());
                     auto found = matchByTitle(res.value().value("events", JsonValue::array()),
                                               c.args["title"].get<std::string>(), "event");
                     if (found.isErr()) return Prep::err(found.error());
                     const auto& e = found.value();
                     return Prep::ok({{{"event_id", e.value("id", 0)}},
                                      "Delete the event \"" + e.value("title", "") + "\"?",
                                      nullptr, {}});
                 }));
    }

    if (svc.notes) {
        auto* notes = svc.notes;
        // AC-226: the same NoteListFilter path as GET /api/v1/notes; archived notes only
        // when asked for by state.
        reg.add(makeSkill("list_notes",
                 "List the user's most recent notes, optionally of one kind (report = the daily "
                 "briefs) or one state (inbox = not yet filed).",
                 SkillTier::Read,
                 objectSchema({{"kind", enumOf({"note", "idea", "bookmark", "howto", "config",
                                                "report"})},
                               {"state", enumOf({"inbox", "filed", "archived"})}}),
                 [notes](const SkillCall& c) -> Out {
                     NoteListFilter filter;
                     if (c.args.contains("kind")) filter.kind = c.args["kind"].get<std::string>();
                     if (c.args.contains("state")) filter.state = c.args["state"].get<std::string>();
                     auto res = notes->listNotes(c.userId, "", 10, filter);
                     if (res.isErr()) return Out::err(res.error());
                     JsonValue data = {{"kind", "notes"}, {"notes", res.value()}};
                     if (!filter.kind.empty()) data["note_kind"] = filter.kind;
                     if (!filter.state.empty()) data["state"] = filter.state;
                     return done(std::move(data), "Your recent notes.");
                 }));

        // AC-227: saved like any other capture: state inbox, server-set source "assistant".
        // Bookmarks need a URL and reports come from the briefs import, so neither is offered.
        reg.add(makeSkill("create_note",
                 "Create a note with a title and a short body; it goes to the Inbox. kind "
                 "defaults to note.",
                 SkillTier::Create,
                 objectSchema({{"title", str(200)}, {"body", str(4000, 0)},
                               {"kind", enumOf({"note", "idea", "howto", "config"})}},
                              {"title", "body"}),
                 [notes](const SkillCall& c) -> Out {
                     JsonValue body = {{"title", c.args["title"]}, {"body_md", c.args["body"]},
                                       {"kind", c.args.value("kind", std::string("note"))},
                                       {"state", "inbox"}};
                     auto res = notes->createNote(c.userId, body, "assistant");
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "note_created"}, {"note", res.value()},
                                  {"page", pageJson(*findPage("notes"))}},
                                 "Saved the note \"" + c.args["title"].get<std::string>() + "\".");
                 }));

        {
            reg.add(makeSkill("delete_note", "Delete one of the user's notes, found by title.",
                     SkillTier::Confirm, objectSchema({{"title", str(200)}}, {"title"}),
                     [notes](const SkillCall& c) -> Out {
                         auto res = notes->deleteNote(c.userId, c.args["note_id"].get<int>());
                         if (res.isErr()) return Out::err(res.error());
                         return done({{"kind", "deleted"}, {"what", "note"}}, "Note deleted.");
                     },
                     [notes](const SkillCall& c) -> Prep {
                         auto res = notes->listNotes(c.userId, "", 100);
                         if (res.isErr()) return Prep::err(res.error());
                         auto found = matchByTitle(res.value().value("notes", JsonValue::array()),
                                                   c.args["title"].get<std::string>(), "note");
                         if (found.isErr()) return Prep::err(found.error());
                         const auto& n = found.value();
                         return Prep::ok({{{"note_id", n.value("id", 0)}},
                                          "Delete the note \"" + n.value("title", "") + "\"?",
                                          nullptr, {}});
                     }));
        }
    }

    if (svc.notifications) {
        auto* notifs = svc.notifications;
        reg.add(makeSkill("unread_notifications", "Show the user's unread notifications.", SkillTier::Read,
                 objectSchema(OrderedJson::object()),
                 [notifs](const SkillCall& c) -> Out {
                     auto res = notifs->getNotifications(c.userId, 10, "", true);
                     if (res.isErr()) return Out::err(res.error());
                     return done({{"kind", "notifications"}, {"notifications", res.value()}},
                                 "Your unread notifications.");
                 }));

        reg.add(makeSkill("mark_notifications_read", "Mark all of the user's notifications as read.",
                 SkillTier::Create, objectSchema(OrderedJson::object()),
                 [notifs](const SkillCall& c) -> Out {
                     auto res = notifs->markAllRead(c.userId);
                     if (res.isErr()) return Out::err(res.error());
                     int n = res.value().value("marked", 0);
                     return done({{"kind", "notifications_read"}, {"marked", n}},
                                 "Marked " + std::to_string(n) + " notifications as read.");
                 }));
    }

    if (svc.files) {
        auto* files = svc.files;
        reg.add(makeSkill("recent_files", "List the user's most recently added files.", SkillTier::Read,
                 objectSchema(OrderedJson::object()),
                 [files](const SkillCall& c) -> Out {
                     auto list = files->listFiles(c.userId, "", "", 10, -1);
                     return done({{"kind", "files"}, {"files", list},
                                  {"page", pageJson(*findPage("files"))}},
                                 "Your recent files.");
                 }));
    }

    // M-26 (F-31, D-68): music, to-dos, rates, calculate, brief, projects, storage. Same
    // registry; see HubSkills.cpp.
    addHubSkills(reg, svc);
    // Fix list 5/6: Library, notes search, appearance, widgets, storage map, calculator.
    addHookupSkills(reg, svc);

    // help lists one plain line per group that has a skill registered (fix list 38), never
    // the model-facing skill descriptions. "groups" is the shape; "skills" carries the same
    // lines as {skill, description} for clients that predate it.
    for (const auto& g : skillGroups()) {
        bool present = false;
        for (const auto& s : reg.skills()) {
            if (s.name != "help" && skillGroupOf(s.name) == g.name) present = true;
        }
        if (!present) continue;
        helpList->push_back({{"group", g.name}, {"summary", g.summary}});
    }
    // Routing groups come from one table (SkillGroups.cpp), not from each skill's code.
    SkillRegistry grouped;
    for (Skill s : reg.skills()) {
        s.group = skillGroupOf(s.name);
        grouped.add(std::move(s));
    }
    return grouped;
}

} // namespace forge
