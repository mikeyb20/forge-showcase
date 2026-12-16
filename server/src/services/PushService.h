#pragma once

#include "../util/Json.h"

#include <future>
#include <stdexcept>
#include <string>

namespace forge {

class NotImplementedError : public std::runtime_error {
public:
    explicit NotImplementedError(const std::string& what)
        : std::runtime_error(what) {}
};

class PushService {
public:
    virtual ~PushService() = default;

    virtual std::future<void> send(int userId,
                                   const std::string& title,
                                   const std::string& body,
                                   const JsonValue& data) = 0;
};

} // namespace forge
