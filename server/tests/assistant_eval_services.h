#pragma once
// Every service the assistant's skills use, built on the test DB, so a registry with all
// skills can be made outside AppContext (MoE guard, skill-accuracy eval). Nothing here talks
// to the network on construction; dry runs never run a skill.
#include "db/Database.h"
#include "services/DashboardService.h"
#include "services/EventService.h"
#include "services/ExchangeRateService.h"
#include "services/FileService.h"
#include "services/MediaService.h"
#include "services/NoteService.h"
#include "services/NotificationService.h"
#include "services/ProjectService.h"
#include "services/SearchService.h"
#include "services/SystemStatsService.h"
#include "services/TodoService.h"
#include "services/WeatherService.h"
#include "services/assistant/AssistantSkills.h"
#include "services/assistant/StorageMap.h"
#include "test_helpers.h"

namespace forge::test {

struct EvalServices {
    Database db{makeTestDbConfig(2)};
    NoteService notes{db};
    EventService events{db};
    SearchService search{db};
    NotificationService notifications{db};
    FileService files{db, "/tmp/forge-assistant-eval"};
    MediaService media{db, files, "/tmp/forge-assistant-eval"};
    TodoService todos{db, nullptr, nullptr};
    ExchangeRateService rates;
    ProjectService projects{db};
    SystemStatsService stats{"/tmp/forge-assistant-eval"};
    WeatherService weather;
    DashboardService dashboard{db};
    StorageMapStore storageMap{db};

    AssistantServices all(bool generalAnswers = false) {
        AssistantServices s;
        s.notes = &notes;
        s.events = &events;
        s.search = &search;
        s.notifications = &notifications;
        s.files = &files;
        s.media = &media;
        s.todos = &todos;
        s.rates = &rates;
        s.projects = &projects;
        s.stats = &stats;
        s.db = &db;
        s.weather = &weather;
        s.dashboard = &dashboard;
        s.storageMap = &storageMap;
        s.generalAnswers = generalAnswers;
        return s;
    }
};

} // namespace forge::test
