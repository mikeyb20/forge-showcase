#pragma once

#include "PushService.h"

#include <future>
#include <string>

namespace forge {

class FcmPushProvider : public PushService {
public:
    FcmPushProvider() = default;

    std::future<void> send(int /*userId*/,
                           const std::string& /*title*/,
                           const std::string& /*body*/,
                           const JsonValue& /*data*/) override {
        std::promise<void> p;
        p.set_exception(std::make_exception_ptr(
            NotImplementedError("FCM push not yet implemented")));
        return p.get_future();
    }
};

} // namespace forge
