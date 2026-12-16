#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class AutomationImportService;
class SchedulerService;

class AutomationController {
public:
    // importService is null when the briefs import is off (no automation_repo,
    // or a bad automation_* setting; the server log says which).
    AutomationController(AutomationImportService* importService, SchedulerService* scheduler);

    void check(RequestContext& ctx);  // POST /api/v1/admin/automation/check (admin)

private:
    AutomationImportService* importService_;
    SchedulerService* scheduler_;
};

} // namespace forge
