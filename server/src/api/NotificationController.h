#pragma once

#include "../core/Middleware.h"

#include <optional>
#include <string>

namespace forge {

class NotificationService;

class NotificationController {
public:
    explicit NotificationController(NotificationService& notificationService);

    void list(RequestContext& ctx);              // GET  /api/v1/notifications
    void count(RequestContext& ctx);             // GET  /api/v1/notifications/count
    void markRead(RequestContext& ctx);          // PUT  /api/v1/notifications/:id/read
    void markAllRead(RequestContext& ctx);       // PUT  /api/v1/notifications/read-all
    void getPreferences(RequestContext& ctx);    // GET  /api/v1/notifications/preferences
    void updatePreferences(RequestContext& ctx); // PUT  /api/v1/notifications/preferences

private:
    NotificationService& notificationService_;
};

} // namespace forge
