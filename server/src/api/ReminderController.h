#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class ReminderService;

class ReminderController {
public:
    explicit ReminderController(ReminderService& svc);

    void get(RequestContext& ctx);  // GET /api/v1/events/:id/reminders
    void set(RequestContext& ctx);  // PUT /api/v1/events/:id/reminders   body {offsets:[...]}

private:
    ReminderService& svc_;
};

} // namespace forge
