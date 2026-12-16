#pragma once

#include "../util/UniqueFd.h"

#include <deque>
#include <functional>
#include <mutex>

namespace forge {

// Hands work from other threads back to the event-loop thread (audit A-18).
//
// post() may be called from any thread: it queues the task and wakes the loop
// through an eventfd. The Server registers fd() with epoll and calls drain() on
// the loop thread, which runs every queued task in order. A task that throws is
// logged and dropped. Tasks still queued when the server stops are dropped.
class LoopQueue {
public:
    LoopQueue();
    LoopQueue(const LoopQueue&) = delete;
    LoopQueue& operator=(const LoopQueue&) = delete;

    // -1 when the eventfd could not be made (then post() runs nothing: callers
    // only post after the Server registered the queue, see attached()).
    int fd() const { return fd_.get(); }

    void post(std::function<void()> task);
    // Loop thread only. Returns how many tasks ran.
    int drain();

    // True once a running Server polls this queue; until then nothing would
    // ever drain it, so callers do their work inline instead.
    bool attached() const { return attached_; }
    void setAttached(bool on) { attached_ = on; }

private:
    UniqueFd fd_;
    std::mutex mutex_;
    std::deque<std::function<void()>> tasks_;
    bool attached_ = false;
};

} // namespace forge
