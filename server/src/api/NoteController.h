#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class NoteService;
struct NoteListFilter;

class NoteController {
public:
    explicit NoteController(NoteService& noteService);

    void create(RequestContext& ctx);   // POST   /api/v1/notes
    void list(RequestContext& ctx);     // GET    /api/v1/notes
    void get(RequestContext& ctx);         // GET    /api/v1/notes/:id
    void inboxCount(RequestContext& ctx);  // GET    /api/v1/notes/inbox/count
    void listTags(RequestContext& ctx);    // GET    /api/v1/tags
    void update(RequestContext& ctx);   // PUT    /api/v1/notes/:id
    void remove(RequestContext& ctx);   // DELETE /api/v1/notes/:id

private:
    NoteService& noteService_;
};

// Reads kind, state, tag (repeatable), project_id and include_archived from the query
// into a filter; answers 400 and returns false on a bad project_id. Used by the notes
// list and note search (M-12).
bool readNoteListFilter(RequestContext& ctx, NoteListFilter& filter);

} // namespace forge
