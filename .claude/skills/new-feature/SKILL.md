---
name: new-feature
description: Scaffold a new Forge feature end to end: service + controller with SvcResult errors, routes, migration, SDK API module, web page and Catch2 test stubs, following existing files. Use for a brand-new feature area.
---

# Skill: New Feature Scaffold

A workflow skill for scaffolding a new feature end-to-end. Given a feature name, creates Service, Controller, migration, and test stubs following existing project conventions. Registers routes and updates build files only with explicit user confirmation.

**Trigger:** User says "new feature", "scaffold feature", "add a new feature", "create feature skeleton", or similar.

---

## Workflow

### Step 1: Gather Requirements

Collect from the user:

| Field | Example | Required |
|-------|---------|----------|
| **Feature name** (PascalCase) | `Notification`, `Playlist` | Yes |
| **Description** | "Push notifications to users" | Yes |
| **Needs DB table?** | Yes / No | Yes |
| **Has frontend?** | Yes / No | Yes |
| **Key entities** | "notifications with title, body, read status" | If DB = Yes |

Derive:
- `snake_case` name: `notification`
- Service class: `NotificationService`
- Controller class: `NotificationController`
- Test file: `test_notification.cpp`
- Migration: `NNN_add_notifications.sql` (if DB = Yes)
- API prefix: `/api/v1/notifications`

### Step 2: Determine Scope

| DB? | Frontend? | Scope | Files Created |
|-----|-----------|-------|---------------|
| Yes | Yes | Full-stack | Migration + Service + Controller + Test + Frontend stubs |
| Yes | No | Backend-only | Migration + Service + Controller + Test |
| No | Yes | Frontend + API | Service + Controller + Test + Frontend stubs |
| No | No | Backend logic | Service + Controller + Test |

Announce: "**Scaffolding: [FeatureName]** — [scope]. Will create [N] files."

### Step 3: Scaffold Migration (if DB = Yes)

Follow `db-migrate` patterns:

1. Scan `server/src/db/migrations/` for highest version.
2. Compute next version (3-digit padded).
3. Generate idempotent SQL based on user's entity description:
   ```sql
   -- NNN_add_feature_name.sql
   CREATE TABLE IF NOT EXISTS feature_names (
       id SERIAL PRIMARY KEY,
       user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       -- entity-specific columns...
       created_at TIMESTAMPTZ DEFAULT NOW(),
       updated_at TIMESTAMPTZ DEFAULT NOW()
   );

   CREATE INDEX IF NOT EXISTS idx_feature_names_user_id ON feature_names(user_id);

   -- Update trigger
   DROP TRIGGER IF EXISTS trg_feature_names_updated ON feature_names;
   CREATE TRIGGER trg_feature_names_updated
       BEFORE UPDATE ON feature_names
       FOR EACH ROW EXECUTE FUNCTION update_updated_at();
   ```
4. Write the migration file.

### Step 4: Scaffold Service

Create `server/src/services/FeatureNameService.h` and `.cpp` following ChatService/FileService patterns:

**Header pattern:**
```cpp
#pragma once
#include "../db/Database.h"
#include "../util/Result.h"
#include <nlohmann/json.hpp>
#include <string>

namespace forge {

class FeatureNameService {
public:
    explicit FeatureNameService(Database& db);

    // CRUD stubs — fill in during implementation
    SvcResult<nlohmann::json> create(int userId, const nlohmann::json& data);
    SvcResult<nlohmann::json> getById(int id);
    SvcResult<nlohmann::json> list(int userId, const std::string& cursor = "", int limit = 20);
    Result<bool> update(int id, int userId, const nlohmann::json& data);
    Result<bool> remove(int id, int userId);

private:
    Database& db_;
    nlohmann::json rowToJson(const DbRow& row) const;
};

} // namespace forge
```

**Implementation pattern:**
```cpp
#include "FeatureNameService.h"
#include "../util/Logger.h"

namespace forge {

FeatureNameService::FeatureNameService(Database& db) : db_(db) {}

SvcResult<nlohmann::json> FeatureNameService::create(int userId, const nlohmann::json& data) {
    // TODO: Implement
    return SvcResult<nlohmann::json>::error("Not implemented");
}

// ... remaining stubs with TODO markers

} // namespace forge
```

### Step 5: Scaffold Controller

Create `server/src/api/FeatureNameController.h` and `.cpp` following ChatController patterns:

**Header pattern:**
```cpp
#pragma once
#include "../core/Middleware.h"
#include "../services/FeatureNameService.h"

namespace forge {

class FeatureNameController {
public:
    explicit FeatureNameController(FeatureNameService& service);

    void create(RequestContext& ctx);
    void getById(RequestContext& ctx);
    void list(RequestContext& ctx);
    void update(RequestContext& ctx);
    void remove(RequestContext& ctx);

private:
    FeatureNameService& service_;
};

} // namespace forge
```

**Implementation pattern** includes:
- JSON body parsing with validation
- Auth user extraction from `ctx.userId`
- `SvcResult<T>` checking before `.value()` access
- Errors: `ServiceError::notFound/forbidden/...` from the service, mapped to a status with `mapServiceError()` (server/src/core/Middleware.h)
- Logger calls with appropriate category

### Step 6: Show Route Registrations

Present the additions needed for `server/src/core/AppContext.cpp`:

```cpp
// Feature Name routes
router.get("/api/v1/feature-names", authMiddleware, [&](RequestContext& ctx) {
    featureNameController.list(ctx);
});
router.post("/api/v1/feature-names", authMiddleware, [&](RequestContext& ctx) {
    featureNameController.create(ctx);
});
router.get("/api/v1/feature-names/:id", authMiddleware, [&](RequestContext& ctx) {
    featureNameController.getById(ctx);
});
router.put("/api/v1/feature-names/:id", authMiddleware, [&](RequestContext& ctx) {
    featureNameController.update(ctx);
});
router.del("/api/v1/feature-names/:id", authMiddleware, [&](RequestContext& ctx) {
    featureNameController.remove(ctx);
});
```

**Wait for user confirmation before modifying AppContext.cpp.**

### Step 7: Scaffold Frontend (if Frontend = Yes)

Copy the shape of an existing feature (notes is the most complete) rather than writing from memory:

- **Types:** `packages/forge-sdk/src/types/featureName.ts` (see `types/note.ts`): app-facing types plus request/response shapes.
- **API module:** `packages/forge-sdk/src/api/featureName.ts` (see `api/notes.ts`): `getApiClient()` from `../configure.ts`, a `Raw*` snake_case interface, a mapper to the camelCase type, cursor params on list calls. Export it from `packages/forge-sdk/src/index.ts`. Add `featureName.test.ts` beside it.
- **WebSocket payloads:** validate with `packages/forge-sdk/src/ws/validation.ts`; never cast `Record<string, unknown>`.
- **Page:** `frontend/src/pages/FeatureNamePage.tsx`, lazy-loaded in `frontend/src/App.tsx` inside the `<Route element={<AuthenticatedLayout />}>` group (signed-in pages are all `React.lazy`).
- **Nav entry:** `frontend/src/components/layout/navItems.ts`.
- **Phone:** only if asked; screens live in `mobile/` and use the same SDK module.

**Wait for user confirmation before modifying App.tsx or navItems.ts.**

### Step 8: Scaffold Test File

Create `server/tests/test_feature_name.cpp` following existing test patterns:

```cpp
#include <catch2/catch_test_macros.hpp>
#include "../src/db/Database.h"
#include "../src/services/FeatureNameService.h"
// Integration test includes as needed

TEST_CASE("FeatureName Service", "[feature_name]") {
    // TODO: Set up test database connection

    SECTION("create returns success with valid data") {
        // TODO: Implement
    }

    SECTION("getById returns the created record") {
        // TODO: Implement
    }

    SECTION("list returns paginated results") {
        // TODO: Implement
    }

    SECTION("update modifies existing record") {
        // TODO: Implement
    }

    SECTION("remove deletes the record") {
        // TODO: Implement
    }
}
```

### Step 9: Show CMakeLists.txt Additions

Present the additions needed for `server/CMakeLists.txt`:

```cmake
# In the server sources list:
src/services/FeatureNameService.cpp
src/api/FeatureNameController.cpp

# In the test sources list:
tests/test_feature_name.cpp
```

**Wait for user confirmation before modifying CMakeLists.txt.**

After confirmation, build and verify:
```bash
cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc) && ./forge-tests
```

---

## Key Rules

- **NEVER auto-modify AppContext.cpp or CMakeLists.txt** without explicit user confirmation.
- **ALWAYS scaffold test files** — features without tests are incomplete.
- **ALWAYS follow existing naming conventions:** PascalCase classes, snake_case files, kebab-case URLs.
- **ALWAYS use `Result<T>` return types** in services — never throw exceptions for business logic errors.
- **ALWAYS include `TODO` markers** in stub implementations so they're easy to find.
- **Template sources:** Use ChatService, ChatController, and test_chat.cpp as reference patterns.

---

## Scope Discipline (Non-Negotiable)

- **NEVER implement business logic.** Only create stubs with TODO markers.
- **NEVER modify existing features.** Only add new files and registrations.
- **NEVER modify AppContext.cpp or CMakeLists.txt without confirmation.**
- **NEVER skip the test scaffold.** Every feature gets a test file.
- **ALWAYS present route registrations and build changes for review** before applying.
- **ALWAYS verify the build compiles** after all scaffolding is done.

---

## Checklist

### Requirements
- [ ] Feature name collected (PascalCase)
- [ ] DB table need determined
- [ ] Frontend need determined
- [ ] Scope announced to user

### Scaffolding
- [ ] Migration created (if DB = Yes)
- [ ] Service .h and .cpp created
- [ ] Controller .h and .cpp created
- [ ] Test file created with sections for each CRUD operation

### Registration (requires user confirmation)
- [ ] Route registrations shown to user
- [ ] AppContext.cpp modified (after confirmation)
- [ ] CMakeLists.txt additions shown to user
- [ ] CMakeLists.txt modified (after confirmation)

### Verification
- [ ] Server builds cleanly
- [ ] All existing tests still pass
- [ ] New test file compiles (stubs may not pass yet)
