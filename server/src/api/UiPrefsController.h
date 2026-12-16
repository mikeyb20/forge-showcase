#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class UiPrefsService;

// The caller's own UI preferences (fix list 59). Both routes need auth.
class UiPrefsController {
public:
    explicit UiPrefsController(UiPrefsService& svc);

    // GET /api/v1/me/ui-prefs/:key -> {"key", "value" (null if never saved), "updated_at"}.
    // One keyed value, so there is nothing to page: no cursor.
    void get(RequestContext& ctx);
    // PUT /api/v1/me/ui-prefs/:key  body {"value": ...} -> the tidied value as saved.
    void put(RequestContext& ctx);

private:
    UiPrefsService& svc_;
};

} // namespace forge
