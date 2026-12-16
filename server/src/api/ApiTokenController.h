#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class ApiTokenService;

// API tokens (Forge Hub F-08). Login only: these routes are wired with no
// token scope, so no API token can list, create or revoke tokens (D-17).
class ApiTokenController {
public:
    explicit ApiTokenController(ApiTokenService& service);

    void list(RequestContext& ctx);    // GET    /api/v1/tokens?cursor=&limit=
    void create(RequestContext& ctx);  // POST   /api/v1/tokens {name, scopes}
    void revoke(RequestContext& ctx);  // DELETE /api/v1/tokens/:id

private:
    ApiTokenService& service_;
};

} // namespace forge
