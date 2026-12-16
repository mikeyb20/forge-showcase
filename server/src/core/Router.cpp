#include "Router.h"
#include "HttpParser.h"
#include "HttpResponse.h"

namespace forge {

void Router::get(const std::string& pattern, RouteHandler handler) {
    addRoute("GET", pattern, std::move(handler));
}

void Router::post(const std::string& pattern, RouteHandler handler) {
    addRoute("POST", pattern, std::move(handler));
}

void Router::put(const std::string& pattern, RouteHandler handler) {
    addRoute("PUT", pattern, std::move(handler));
}

void Router::del(const std::string& pattern, RouteHandler handler) {
    addRoute("DELETE", pattern, std::move(handler));
}

void Router::patch(const std::string& pattern, RouteHandler handler) {
    addRoute("PATCH", pattern, std::move(handler));
}

// Middleware overloads
void Router::get(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler) {
    addRoute("GET", pattern, std::move(mws), std::move(handler));
}

void Router::post(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler) {
    addRoute("POST", pattern, std::move(mws), std::move(handler));
}

void Router::put(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler) {
    addRoute("PUT", pattern, std::move(mws), std::move(handler));
}

void Router::del(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler) {
    addRoute("DELETE", pattern, std::move(mws), std::move(handler));
}

void Router::patch(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler) {
    addRoute("PATCH", pattern, std::move(mws), std::move(handler));
}

void Router::addRoute(const std::string& method, const std::string& pattern,
                       RouteHandler handler) {
    addRoute(method, pattern, {}, std::move(handler));
}

void Router::addRoute(const std::string& method, const std::string& pattern,
                       std::vector<MiddlewareFn> routeMiddleware, RouteHandler handler) {
    Route route;
    route.method = method;
    route.segments = splitPath(pattern);
    route.routeMiddleware = std::move(routeMiddleware);
    route.handler = std::move(handler);
    routes_.push_back(std::move(route));
}

void Router::use(MiddlewareFn middleware) {
    globalMiddleware_.push_back(std::move(middleware));
}

void Router::setFallback(RouteHandler handler) {
    fallback_ = std::move(handler);
}

void Router::dispatch(RequestContext& ctx) const {
    auto dispatchChain = [this](RequestContext& c, Handler handler) {
        Handler chain = buildMiddlewareChain(std::move(handler), globalMiddleware_);
        chain(c);
    };

    bool pathMatched = false;

    for (const auto& route : routes_) {
        PathParams params;
        if (matchPath(route.segments, ctx.request.path, params)) {
            pathMatched = true;
            if (route.method == ctx.request.method) {
                ctx.pathParams = std::move(params);
                Handler inner = buildMiddlewareChain(route.handler, route.routeMiddleware);
                dispatchChain(ctx, std::move(inner));
                return;
            }
        }
    }

    if (pathMatched) {
        dispatchChain(ctx, [](RequestContext& c) { c.respond(HttpResponse::methodNotAllowed()); });
        return;
    }

    if (ctx.request.path.starts_with("/api/")) {
        dispatchChain(ctx, [](RequestContext& c) { c.respond(HttpResponse::notFound()); });
        return;
    }

    dispatchChain(ctx, fallback_ ? fallback_ : [](RequestContext& c) { c.respond(HttpResponse::notFound()); });
}

size_t Router::routeCount() const {
    return routes_.size();
}

std::vector<std::pair<std::string, std::string>> Router::routeList() const {
    std::vector<std::pair<std::string, std::string>> out;
    out.reserve(routes_.size());
    for (const auto& route : routes_) {
        std::string pattern;
        for (const auto& seg : route.segments) pattern += "/" + seg;
        out.emplace_back(route.method, pattern.empty() ? "/" : pattern);
    }
    return out;
}

std::vector<std::string> Router::splitPath(const std::string& path) {
    std::vector<std::string> segments;
    size_t start = 0;

    // Skip leading slash
    if (!path.empty() && path[0] == '/') {
        start = 1;
    }

    while (start < path.size()) {
        size_t end = path.find('/', start);
        if (end == std::string::npos) {
            segments.push_back(path.substr(start));
            break;
        }
        segments.push_back(path.substr(start, end - start));
        start = end + 1;
    }

    return segments;
}

bool Router::matchPath(const std::vector<std::string>& patternSegs,
                        const std::string& path, PathParams& outParams) {
    auto pathSegs = splitPath(path);

    if (patternSegs.size() != pathSegs.size()) {
        return false;
    }

    PathParams params;
    for (size_t i = 0; i < patternSegs.size(); ++i) {
        if (!patternSegs[i].empty() && patternSegs[i][0] == ':') {
            // Path parameter — capture it
            params[patternSegs[i].substr(1)] = pathSegs[i];
        } else if (patternSegs[i] != pathSegs[i]) {
            return false;
        }
    }

    outParams = std::move(params);
    return true;
}

} // namespace forge
