#pragma once

#include "Middleware.h"

#include <functional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace forge {

using RouteHandler = Handler;

class Router {
public:
    void get(const std::string& pattern, RouteHandler handler);
    void post(const std::string& pattern, RouteHandler handler);
    void put(const std::string& pattern, RouteHandler handler);
    void del(const std::string& pattern, RouteHandler handler);
    void patch(const std::string& pattern, RouteHandler handler);

    // Per-route middleware overloads (vector — also accepts single via initializer_list)
    void get(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler);
    void post(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler);
    void put(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler);
    void del(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler);
    void patch(const std::string& pattern, std::vector<MiddlewareFn> mws, RouteHandler handler);

    void addRoute(const std::string& method, const std::string& pattern, RouteHandler handler);
    void addRoute(const std::string& method, const std::string& pattern,
                  std::vector<MiddlewareFn> routeMiddleware, RouteHandler handler);

    void use(MiddlewareFn middleware);
    void setFallback(RouteHandler handler);

    void dispatch(RequestContext& ctx) const;
    size_t routeCount() const;
    // Every registered route as {method, pattern}, in registration order
    // (e.g. {"GET", "/api/v1/notes/:id"}). For tests that walk all routes.
    std::vector<std::pair<std::string, std::string>> routeList() const;

private:
    using PathParams = std::unordered_map<std::string, std::string>;

    struct Route {
        std::string method;
        std::vector<std::string> segments;  // pre-split pattern
        std::vector<MiddlewareFn> routeMiddleware;
        RouteHandler handler;
    };
    std::vector<Route> routes_;
    std::vector<MiddlewareFn> globalMiddleware_;
    RouteHandler fallback_;

    static std::vector<std::string> splitPath(const std::string& path);
    static bool matchPath(const std::vector<std::string>& patternSegs,
                          const std::string& path, PathParams& outParams);
};

} // namespace forge
