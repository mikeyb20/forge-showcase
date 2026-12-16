#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class EventService;

class EventController {
public:
    explicit EventController(EventService& eventService);

    void create(RequestContext& ctx);     // POST   /api/v1/events
    void list(RequestContext& ctx);       // GET    /api/v1/events
    void get(RequestContext& ctx);        // GET    /api/v1/events/:id
    void update(RequestContext& ctx);     // PUT    /api/v1/events/:id
    void remove(RequestContext& ctx);     // DELETE /api/v1/events/:id
    void instances(RequestContext& ctx);  // GET    /api/v1/events/instances?from=&to=&limit=

private:
    EventService& eventService_;
};

} // namespace forge
