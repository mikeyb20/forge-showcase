#include "Json.h"

#include <stdexcept>

namespace forge {

JsonValue Json::parse(const std::string& str) {
    try {
        return nlohmann::json::parse(str);
    } catch (const nlohmann::json::parse_error& e) {
        throw std::runtime_error(std::string("JSON parse error: ") + e.what());
    }
}

std::string Json::serialize(const JsonValue& value) {
    return value.dump();
}

bool Json::isValid(const std::string& str) {
    return nlohmann::json::accept(str);
}

} // namespace forge
