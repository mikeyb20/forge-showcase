#pragma once

#include <string>
#include <vector>

namespace forge {

// Skill groups ("route like MoE", docs/assistant.md "Routing"). With routing on, the model first
// picks one group from these one-line descriptions, and only that group's skills (plus help,
// and answer when the model may write free text) go into the second request. So a new skill
// makes only its own group's requests longer.
//
// Every skill gets its group here, by name, in one table (applied by buildAssistantSkills);
// a skill missing from the table lands in kDefaultSkillGroup.
struct SkillGroupInfo {
    std::string name;         // ≤ 32 chars (assistant_usage.skill_group)
    std::string description;  // what the router reads
    // One plain line for people, shown when they ask "what can you do?" (help). No skill
    // names, formats or limits: those stay in the model-facing descriptions.
    std::string summary;
};

inline constexpr const char* kDefaultSkillGroup = "site";

// All groups, in the order the router and the settings page list them.
const std::vector<SkillGroupInfo>& skillGroups();

// The group of a skill by name; kDefaultSkillGroup for a skill not in the table.
std::string skillGroupOf(const std::string& skillName);

bool isSkillGroup(const std::string& name);

} // namespace forge
