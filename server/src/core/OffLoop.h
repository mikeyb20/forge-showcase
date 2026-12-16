#pragma once

#include "LoopQueue.h"
#include "Middleware.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"

#include <atomic>
#include <exception>
#include <functional>
#include <memory>
#include <string>

namespace forge {

// Run slow, self-contained work (Argon2, audit A-18) on a worker thread and
// finish the request on the event loop once it is done.
//
//   offLoop<bool>(ctx, worker, loop,
//       [hash, pw] { return Crypto::verifyPassword(pw, hash); },     // worker thread
//       [this](RequestContext& ctx, bool ok) { ... ctx.respond(...); }); // event loop
//
// `work` must not touch the database or any event-loop state: capture copies.
// `then` runs on the loop with the request's context rebuilt, and must answer.
// With no Server polling the queue (in-process tests, tools), both run inline.
// A full worker queue answers 429 with Retry-After 1 at once.
template <class R>
void offLoop(RequestContext& ctx, BackgroundWorker* worker, LoopQueue* loop,
             std::function<R()> work, std::function<void(RequestContext&, R)> then) {
    if (!worker || !loop || !loop->attached() || !ctx.deferrer) {
        then(ctx, work());
        return;
    }
    static std::atomic<uint64_t> seq{0};
    Deferrer* deferrer = ctx.deferrer;
    const ReplyHandle handle{ctx.connection.fdRaw(), ctx.connection.id};
    auto thenPtr = std::make_shared<std::function<void(RequestContext&, R)>>(std::move(then));
    auto job = [work = std::move(work), thenPtr, deferrer, handle, loop]() {
        std::shared_ptr<R> result;
        std::string failure;
        try {
            result = std::make_shared<R>(work());
        } catch (const std::exception& e) {
            failure = e.what();
        } catch (...) {
            failure = "unknown error";
        }
        loop->post([thenPtr, deferrer, handle, result, failure]() {
            deferrer->resume(handle, [&](RequestContext& c) {
                if (!result) {
                    Logger::error("http", "Off-loop work failed",
                                  {{"request_id", c.requestId}, {"error", failure}});
                    c.respond(HttpResponse::serverError("Internal Server Error"));
                    return;
                }
                (*thenPtr)(c, *result);
            });
        });
    };
    const std::string key = "req-" + std::to_string(++seq);
    // The loop is busy running this handler, so the job's post() can't be
    // drained before hold() below parks the request.
    if (worker->submit(key, std::move(job)) != BackgroundWorker::Submit::Queued) {
        ctx.respond(HttpResponse::tooManyRequests(1, "The server is busy. Try again in a moment."));
        return;
    }
    deferrer->hold(ctx);
}

} // namespace forge
