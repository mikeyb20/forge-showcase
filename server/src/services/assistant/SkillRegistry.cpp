#include "SkillRegistry.h"
#include "SkillGroups.h"

#include <stdexcept>

namespace forge {

const char* skillTierName(SkillTier tier) {
    switch (tier) {
        case SkillTier::Read:    return "read";
        case SkillTier::Create:  return "create";
        case SkillTier::Confirm: return "confirm";
    }
    return "read";
}

void SkillRegistry::add(Skill skill) {
    if (skill.name.empty() || !skill.run) {
        throw std::invalid_argument("skill needs a name and run()");
    }
    if (find(skill.name)) {
        throw std::invalid_argument("duplicate skill: " + skill.name);
    }
    if (skill.tier == SkillTier::Confirm && !skill.prepare) {
        throw std::invalid_argument("confirm-tier skill needs prepare(): " + skill.name);
    }
    if (skill.argsSchema.is_null()) {
        skill.argsSchema = {{"type", "object"}, {"properties", OrderedJson::object()},
                            {"additionalProperties", false}};
    }
    if (!skill.argsSchema.is_object() || skill.argsSchema.value("type", "") != "object") {
        throw std::invalid_argument("args schema must be an object schema: " + skill.name);
    }
    skills_.push_back(std::move(skill));
}

const Skill* SkillRegistry::find(const std::string& name) const {
    for (const auto& s : skills_) {
        if (s.name == name) return &s;
    }
    return nullptr;
}

std::string SkillRegistry::groupOf(const Skill& skill) {
    return skill.group.empty() ? std::string(kDefaultSkillGroup) : skill.group;
}

std::vector<std::string> SkillRegistry::groups() const {
    std::vector<std::string> out;
    for (const auto& s : skills_) {
        auto g = groupOf(s);
        bool seen = false;
        for (const auto& o : out) seen = seen || o == g;
        if (!seen) out.push_back(std::move(g));
    }
    return out;
}

SkillRegistry SkillRegistry::subset(const std::function<bool(const Skill&)>& keep) const {
    SkillRegistry out;
    for (const auto& s : skills_) {
        if (keep(s)) out.skills_.push_back(s);
    }
    return out;
}

SkillRegistry SkillRegistry::forGroup(const std::string& group, bool withAnswer) const {
    return subset([&](const Skill& s) {
        if (s.name == "answer") return withAnswer;
        return s.name == "help" || groupOf(s) == group;
    });
}

OrderedJson SkillRegistry::pickSchema() const {
    OrderedJson branches = OrderedJson::array();
    for (const auto& s : skills_) {
        branches.push_back({
            {"type", "object"},
            {"properties", OrderedJson{{"skill", {{"const", s.name}}}, {"args", s.argsSchema}}},
            {"required", {"skill", "args"}},
            {"additionalProperties", false},
        });
    }
    return OrderedJson{{"anyOf", branches}};
}

std::string SkillRegistry::catalog() const {
    std::string out;
    for (const auto& s : skills_) {
        out += "- " + s.name + ": " + s.description;
        // Spell out enum choices: the model only sees them here, not in the grammar.
        if (s.argsSchema.contains("properties")) {
            for (const auto& [prop, sch] : s.argsSchema["properties"].items()) {
                if (!sch.contains("enum")) continue;
                out += " " + prop + " is one of:";
                for (const auto& e : sch["enum"]) out += " " + e.get<std::string>();
                out += ".";
            }
        }
        out += "\n";
    }
    return out;
}

namespace {

bool matchesType(const std::string& type, const JsonValue& v) {
    if (type == "object") return v.is_object();
    if (type == "string") return v.is_string();
    if (type == "integer") return v.is_number_integer();
    if (type == "number") return v.is_number();
    if (type == "boolean") return v.is_boolean();
    if (type == "array") return v.is_array();
    return false;
}

} // namespace

std::optional<std::string> SkillRegistry::validateArgs(const OrderedJson& schema,
                                                       const JsonValue& value,
                                                       const std::string& path) {
    // Schema and value are different json types; compare primitives by their serialization.
    if (schema.contains("const") && value.dump() != schema["const"].dump()) {
        return path + " must be " + schema["const"].dump();
    }
    if (schema.contains("enum")) {
        bool found = false;
        for (const auto& e : schema["enum"]) {
            if (e.dump() == value.dump()) { found = true; break; }
        }
        if (!found) return path + " is not one of the allowed values";
    }
    if (schema.contains("type")) {
        std::string type = schema["type"].get<std::string>();
        if (!matchesType(type, value)) return path + " must be " + type;
    }
    if (value.is_string()) {
        auto len = value.get_ref<const std::string&>().size();
        if (schema.contains("minLength") && len < schema["minLength"].get<size_t>()) {
            return path + " is too short";
        }
        if (schema.contains("maxLength") && len > schema["maxLength"].get<size_t>()) {
            return path + " is too long";
        }
    }
    if (value.is_number_float()) {
        auto n = value.get<double>();
        if (schema.contains("minimum") && n < schema["minimum"].get<double>()) {
            return path + " is below the minimum";
        }
        if (schema.contains("maximum") && n > schema["maximum"].get<double>()) {
            return path + " is above the maximum";
        }
    }
    if (value.is_number_integer()) {
        auto n = value.get<long long>();
        if (schema.contains("minimum") && n < schema["minimum"].get<long long>()) {
            return path + " is below the minimum";
        }
        if (schema.contains("maximum") && n > schema["maximum"].get<long long>()) {
            return path + " is above the maximum";
        }
    }
    if (value.is_array()) {
        if (schema.contains("minItems") && value.size() < schema["minItems"].get<size_t>()) {
            return path + " has too few items";
        }
        if (schema.contains("maxItems") && value.size() > schema["maxItems"].get<size_t>()) {
            return path + " has too many items";
        }
        if (schema.contains("items")) {
            for (size_t i = 0; i < value.size(); ++i) {
                if (auto err = validateArgs(schema["items"], value[i],
                                            path + "[" + std::to_string(i) + "]")) {
                    return err;
                }
            }
        }
    }
    if (value.is_object()) {
        const OrderedJson empty = OrderedJson::object();
        const OrderedJson& props = schema.contains("properties") ? schema["properties"] : empty;
        if (schema.contains("required")) {
            for (const auto& r : schema["required"]) {
                if (!value.contains(r.get<std::string>())) {
                    return path + "." + r.get<std::string>() + " is required";
                }
            }
        }
        bool closed = schema.value("additionalProperties", true) == false;
        for (auto it = value.begin(); it != value.end(); ++it) {
            if (props.contains(it.key())) {
                if (auto err = validateArgs(props[it.key()], it.value(), path + "." + it.key())) {
                    return err;
                }
            } else if (closed) {
                return path + "." + it.key() + " is not allowed";
            }
        }
    }
    return std::nullopt;
}

} // namespace forge
