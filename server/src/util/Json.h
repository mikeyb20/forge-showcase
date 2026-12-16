#pragma once

#include <string>
#include <nlohmann/json.hpp>

namespace forge {

using JsonValue = nlohmann::json;

class Json {
public:
    static JsonValue parse(const std::string& str);
    static std::string serialize(const JsonValue& value);
    static bool isValid(const std::string& str);
};

} // namespace forge
