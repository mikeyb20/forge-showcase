#pragma once

#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace forge {

// Schemas keep the order they are written in: the model fills properties in schema order, so
// "skill" must come before "args" and a title before its details. (JsonValue sorts keys.)
using OrderedJson = nlohmann::ordered_json;

// What a skill may do without the user's say-so.
//   Read    — runs right away, changes nothing.
//   Create  — runs right away, only adds or marks things (nothing is lost).
//   Confirm — prepare() resolves the target and returns a summary; run() happens only after
//             the user confirms that summary (see AssistantService::confirm).
enum class SkillTier { Read, Create, Confirm };

const char* skillTierName(SkillTier tier);

// Everything a skill knows about the caller. Skills act as this user, through the same
// owner-scoped services the REST API uses, so they can never do more than the user could.
struct SkillCall {
    int userId = 0;
    std::string userRole;
    JsonValue args;            // already validated against Skill::argsSchema
    std::string timezone;      // IANA name from the client, "UTC" if absent
    std::string nowLocal;      // "YYYY-MM-DDTHH:MM" in that timezone, from the client
};

struct SkillOutput {
    JsonValue data = JsonValue::object();  // structured result the client renders
    std::string message;                   // one short line for the user
};

// One of several targets a Confirm-tier skill found (M-26, done_todo). Each is parked under its
// own one-time token; tapping the choice confirms that one.
struct PreparedChoice {
    JsonValue resolvedArgs;
    JsonValue item;  // what the client shows for the choice (hub text stays in data)
};

// Result of Confirm-tier preparation: the exact args run() will get, and what the user sees.
// `summary` is the reply's one-line message, which clients send back as history, so it holds
// no hub text the user did not type (AC-202); `data`, when set, is shown with the card.
// With `choices`, there is no single card: the reply lists them, each with its own token.
struct PreparedAction {
    JsonValue resolvedArgs;
    std::string summary;
    JsonValue data = nullptr;
    std::vector<PreparedChoice> choices;
};

struct Skill {
    std::string name;
    std::string description;   // one line the model reads when picking
    std::string group;         // routing group (SkillGroups.h); empty = kDefaultSkillGroup
    SkillTier tier = SkillTier::Read;
    // Offered to admins only (lane L4): skills that reveal the server's folders, backups or
    // other users' data. Members' prompts never name them and the service refuses to run them.
    bool adminOnly = false;
    OrderedJson argsSchema;    // JSON Schema subset (see SkillRegistry::validateArgs)
    std::function<SvcResult<SkillOutput>(const SkillCall&)> run;
    // Confirm tier only: resolve the target (e.g. a note title → id) and describe it.
    std::function<SvcResult<PreparedAction>(const SkillCall&)> prepare;
};

class SkillRegistry {
public:
    // Throws std::invalid_argument on a duplicate name, a Confirm skill without prepare,
    // or a schema that is not an object schema — these are programming errors.
    void add(Skill skill);

    const Skill* find(const std::string& name) const;
    const std::vector<Skill>& skills() const { return skills_; }

    // The group a skill counts in: its own, or kDefaultSkillGroup when it has none.
    static std::string groupOf(const Skill& skill);
    // Distinct groups of the registered skills, in registration order.
    std::vector<std::string> groups() const;
    // A registry with only the skills keep() accepts (same order). Skills are copied.
    SkillRegistry subset(const std::function<bool(const Skill&)>& keep) const;
    // One group's skills, plus help (always) and answer (when withAnswer), so a request the
    // router sent to the wrong group can still be answered. Help and answer stay first.
    SkillRegistry forGroup(const std::string& group, bool withAnswer = true) const;

    // Schema for the model's whole answer: {"skill": <name>, "args": {...}} as an anyOf with
    // one branch per skill, so constrained decoding can only produce a valid pick.
    OrderedJson pickSchema() const;

    // "- name: description" lines for the system prompt, with each enum arg's choices.
    std::string catalog() const;

    // Validates against the subset of JSON Schema the registry uses: type
    // object/string/integer/number/boolean/array, properties, required,
    // additionalProperties:false, enum, const, minLength/maxLength, minimum/maximum,
    // items/minItems/maxItems. Returns an error message or nullopt.
    static std::optional<std::string> validateArgs(const OrderedJson& schema, const JsonValue& value,
                                                   const std::string& path = "args");

private:
    std::vector<Skill> skills_;
};

} // namespace forge
