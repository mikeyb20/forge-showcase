#pragma once

#include "Middleware.h"
#include "../util/Constants.h"

#include <string>

namespace forge {

class StaticFileHandler {
public:
    // Serve a static file for the given request.
    // For small files (<= FILE_CHUNK_SIZE), writes full response via ctx.respond().
    // For large files, writes headers + first chunk, stores StreamSource on connection.
    static void serve(RequestContext& ctx, const std::string& frontendDist);

private:
    static std::string resolveFilePath(const HttpRequest& request,
                                        const std::string& frontendDist);
};

} // namespace forge
