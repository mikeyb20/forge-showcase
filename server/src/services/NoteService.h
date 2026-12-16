#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"
#include "TagService.h"

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

namespace forge {

// A note that mirrors a file kept somewhere else (today: automation output in
// GitHub). Written only by the importer, never through the public API.
struct ExternalNote {
    int ownerId = 0;
    std::string externalKey;   // e.g. "automation:outputs/brief-2026-12-07.md"
    std::string externalRev;   // Git blob SHA of the imported file
    std::string kind;          // a notes.kind value, e.g. "report"
    std::string source;        // e.g. "automation:brief"
    std::string title;         // 1..MAX_TITLE bytes
    std::string bodyMd;        // at most MAX_BODY bytes
    std::string createdDate;   // YYYY-MM-DD: created_at is 00:00 of that day in createdTz
    std::string createdTz;     // IANA zone, e.g. "America/Toronto"
};

// Optional filters for listNotes. Empty fields mean "no filter".
struct NoteListFilter {
    std::string kind;            // a notes.kind value; anything else is a bad request
    std::string state;           // inbox, filed or archived; set = only that state
    std::optional<int> projectId;
    bool includeArchived = false;  // with no state: archived notes are hidden unless true
    std::vector<std::string> tags;  // every one must be on the note (any case)
};

enum class ExternalUpsertOutcome { Created, Updated, Unchanged };

// Personal markdown notes (title + body_md). Owner-scoped: all reads/writes require the
// caller to own the note. Returns SvcResult<JsonValue>; never throws on user input.
class NoteService {
public:
    explicit NoteService(Database& db);

    SvcResult<JsonValue> listNotes(int userId, const std::string& cursor, int limit,
                                   const NoteListFilter& filter = {});

    // True for the kinds in the notes_kind_check constraint (migration 020).
    static bool isValidKind(const std::string& kind);
    // Appends " AND ..." conditions for a filter on rows of `table` (a table name or
    // alias), with parameters from $paramIdx on; shared by the list and search (M-12).
    static std::optional<ServiceError> appendFilterSql(const NoteListFilter& filter,
                                                       const std::string& table,
                                                       std::string& sql,
                                                       std::vector<std::string>& params,
                                                       int& paramIdx);
    SvcResult<JsonValue> getNote(int userId, int noteId);
    // {count}: the caller's notes in state inbox.
    SvcResult<JsonValue> inboxCount(int userId);
    // The caller's tags (notes and projects) with use counts; see TagService.
    SvcResult<JsonValue> listTags(int userId, const std::string& cursor, int limit) {
        return tags_.listTags(userId, cursor, limit);
    }
    // serverSource (e.g. "token:claude"): set by the server, replaces any body source.
    SvcResult<JsonValue> createNote(int userId, const JsonValue& body,
                                    const std::string& serverSource = "");
    SvcResult<JsonValue> updateNote(int userId, int noteId, const JsonValue& body);
    SvcResult<void> deleteNote(int userId, int noteId);

    // Importer only: insert by (owner_id, external_key), or update title, body and
    // rev when the rev changed. Kind, state and created_at of an existing row are
    // left alone. Unchanged when the stored rev already matches.
    SvcResult<ExternalUpsertOutcome> upsertExternal(const ExternalNote& note);

    static constexpr std::size_t MAX_TITLE = 255;
    static constexpr std::size_t MAX_BODY = 100000; // 100 KB markdown cap
    static constexpr std::size_t MAX_URL = 2048;

private:
    SvcResult<void> verifyOwnership(int userId, int noteId);
    std::optional<ServiceError> checkHubRules(int userId, const std::string& kind,
                                              const std::optional<std::string>& url,
                                              const std::optional<int>& projectId);
    JsonValue noteToJson(const Row& row);

    Database& db_;
    TagService tags_;
};

} // namespace forge
