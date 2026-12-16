#include "AutomationController.h"
#include "../services/AutomationImportService.h"

namespace forge {

AutomationController::AutomationController(AutomationImportService* importService,
                                           SchedulerService* scheduler)
    : importService_(importService), scheduler_(scheduler) {}

void AutomationController::check(RequestContext& ctx) {
    if (!importService_ || !scheduler_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable(
            "Briefs import is off: set the automation_* keys in server.conf "
            "(docs/hosting-homebox.md, Briefs import) and check the server log")));
        return;
    }
    // Fix list 32: the check runs on the scheduler worker, never on the event loop. 202
    // {pending, retry_after_ms, state: "checking", previous_run_at}; the page reads the
    // import status until last_run_at changes.
    auto result = importService_->queueCheckNow(*scheduler_);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::accepted(result.value().dump()));
}

} // namespace forge
