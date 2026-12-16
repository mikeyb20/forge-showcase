#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"
#include "NoteService.h"

#include <string>

namespace forge {

class SearchService {
public:
    explicit SearchService(Database& db);

    // noteFilter narrows the notes results (any type); noteCursor pages type=notes,
    // which then also returns has_more / next_cursor (keyset on rank, then id).
    SvcResult<JsonValue> search(int userId, const std::string& query,
                             const std::string& type, int limit,
                             const NoteListFilter& noteFilter = {},
                             const std::string& noteCursor = "");

private:

    JsonValue searchProjects(int userId, const std::string& query, int limit);
    JsonValue searchFiles(int userId, const std::string& query, int limit);
    JsonValue searchUsers(const std::string& query, int limit);
    JsonValue searchMessages(int userId, const std::string& query, int limit);
    SvcResult<JsonValue> searchNotes(int userId, const std::string& query, int limit,
                                     const NoteListFilter& filter, const std::string& cursor,
                                     bool paged);

    Database& db_;
};

} // namespace forge
