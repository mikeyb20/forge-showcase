#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class CoverShadeService;

// Placeholder-cover shades (fix list 54). Both routes need auth; every row is the caller's own.
class CoverController {
public:
    explicit CoverController(CoverShadeService& svc);

    // GET /api/v1/covers?type=project&keys=12,15  (also repeated keys=). Keyed lookup of at
    // most 200 keys the caller names, so there is nothing to page: no cursor.
    void get(RequestContext& ctx);
    // PUT /api/v1/covers/:type/:key  body {"shade": 0-11}
    void set(RequestContext& ctx);

private:
    CoverShadeService& svc_;
};

} // namespace forge
