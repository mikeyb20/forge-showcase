#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class GithubImportService;

// Add from GitHub (F-21). Both routes are admin only (AC-84).
class GithubImportController {
public:
    explicit GithubImportController(GithubImportService& service);

    void lookup(RequestContext& ctx);      // GET  /api/v1/admin/github/repo?name=
    void add(RequestContext& ctx);         // POST /api/v1/admin/github/repo/import {full_name}

private:
    GithubImportService& service_;
};

} // namespace forge
