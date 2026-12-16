#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class TodoService;

// To-dos (F-27). Every route is signed in and acts on the caller's own list.
// For the automation owner a change is queued (202 {job_id, poll_after_ms});
// the client polls GET /api/v1/todos/jobs/:id like the assistant's jobs.
class TodoController {
public:
    explicit TodoController(TodoService& service);

    void list(RequestContext& ctx);   // GET  /api/v1/todos?cursor=&limit=&status=
    void add(RequestContext& ctx);    // POST /api/v1/todos {text, once?}
    void done(RequestContext& ctx);   // POST /api/v1/todos/:id/done
    void drop(RequestContext& ctx);      // POST /api/v1/todos/:id/drop
    void restore(RequestContext& ctx);   // POST /api/v1/todos/:id/restore
    void undone(RequestContext& ctx);    // POST /api/v1/todos/:id/undone (take back the latest tick)
    void schedule(RequestContext& ctx);  // POST /api/v1/todos/:id/schedule {date, start, end}
    void unschedule(RequestContext& ctx); // POST /api/v1/todos/:id/unschedule
    void job(RequestContext& ctx);    // GET  /api/v1/todos/jobs/:id

private:
    TodoService& service_;
};

} // namespace forge
