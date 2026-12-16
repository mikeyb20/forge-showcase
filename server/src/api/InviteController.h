#pragma once

#include "../core/Middleware.h"
#include "../db/Database.h"

#include <string>

namespace forge {

class InviteController {
public:
    InviteController(Database& db, std::string serverName);

    void create(RequestContext& ctx);    // POST /api/v1/invites
    void list(RequestContext& ctx);      // GET /api/v1/invites
    void remove(RequestContext& ctx);    // DELETE /api/v1/invites/:id
    void validate(RequestContext& ctx);  // GET /api/v1/invites/validate (public)

private:
    Database& db_;
    std::string serverName_;
};

} // namespace forge
