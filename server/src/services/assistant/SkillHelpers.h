#pragma once

// Small builders shared by the skill files (AssistantSkills.cpp, HubSkills.cpp). Internal to
// the assistant: not part of any public API.

#include "SkillRegistry.h"

#include <cctype>
#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace forge {
class SystemStatsService;
}

namespace forge::skills {

using Out = SvcResult<SkillOutput>;
using Prep = SvcResult<PreparedAction>;

inline OrderedJson objectSchema(OrderedJson props, OrderedJson required = OrderedJson::array()) {
    return {{"type", "object"}, {"properties", std::move(props)},
            {"required", std::move(required)}, {"additionalProperties", false}};
}

inline OrderedJson str(int maxLength, int minLength = 1) {
    return {{"type", "string"}, {"minLength", minLength}, {"maxLength", maxLength}};
}

inline OrderedJson enumOf(const std::vector<std::string>& values) {
    return {{"type", "string"}, {"enum", values}};
}

inline Skill makeSkill(std::string name, std::string description, SkillTier tier,
                       OrderedJson argsSchema,
                       std::function<SvcResult<SkillOutput>(const SkillCall&)> run,
                       std::function<SvcResult<PreparedAction>(const SkillCall&)> prepare = {}) {
    Skill s;
    s.name = std::move(name);
    s.description = std::move(description);
    s.tier = tier;
    s.argsSchema = std::move(argsSchema);
    s.run = std::move(run);
    s.prepare = std::move(prepare);
    return s;
}

inline Out done(JsonValue data, std::string message) {
    SkillOutput o;
    o.data = std::move(data);
    o.message = std::move(message);
    return Out::ok(std::move(o));
}

// The page a reply points at: {"key", "path", "label"}.
inline JsonValue page(const char* key, std::string path, const char* label) {
    return {{"key", key}, {"path", std::move(path)}, {"label", label}};
}

// The last good backup (BackupAlertService's file via SystemStatsService): {last_success,
// recorded, overdue, age_hours?}. Admins only, wherever a skill shows it. In HubSkills.cpp.
JsonValue backupFacts(SystemStatsService& stats);

inline std::string lowerCase(std::string s) {
    for (auto& ch : s) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    return s;
}

} // namespace forge::skills
