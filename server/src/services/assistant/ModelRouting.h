#pragma once

#include "LlmClient.h"

#include <map>
#include <memory>
#include <string>

namespace forge {

// Which model answers what (docs/assistant.md "Routing"). Built from the LLM settings
// (LlmSettings.h) and swapped live by AssistantService::setRouting: a worker copies the
// shared_ptr when it starts a job, so a swap never changes a request half-way.
struct ModelRoute {
    std::shared_ptr<LlmClient> client;
    // The answer skill (free text written by the model) is offered only when true: a hosted
    // model can write good replies, a small local one is kept to picking actions.
    bool generalAnswers = true;
    std::string provider;  // "claude" | "local" (what the settings page chose)
    std::string model;     // label, for logs
};

struct ModelRouting {
    // Off: one request with every skill, to defaultRoute (the pre-routing behaviour).
    // On: a router request picks a skill group, then that group's route gets only its skills.
    bool enabled = false;
    ModelRoute router;                         // client null = defaultRoute's
    ModelRoute defaultRoute;
    std::map<std::string, ModelRoute> groups;  // per-group overrides

    const ModelRoute& routerRoute() const { return router.client ? router : defaultRoute; }
    const ModelRoute& forGroup(const std::string& group) const {
        auto it = groups.find(group);
        return it != groups.end() && it->second.client ? it->second : defaultRoute;
    }
};

} // namespace forge
