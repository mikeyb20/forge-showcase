#pragma once

#include "PushService.h"

#include <future>
#include <string>

namespace forge {

class ApnsPushProvider : public PushService {
public:
    ApnsPushProvider() = default;

    std::future<void> send(int /*userId*/,
                           const std::string& /*title*/,
                           const std::string& /*body*/,
                           const JsonValue& /*data*/) override {
        std::promise<void> p;
        p.set_exception(std::make_exception_ptr(
            NotImplementedError("APNS push not yet implemented")));
        return p.get_future();
    }
};

} // namespace forge
