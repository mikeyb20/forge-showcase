#pragma once

#include <condition_variable>
#include <cstddef>
#include <deque>
#include <functional>
#include <mutex>
#include <set>
#include <string>
#include <thread>

namespace forge {

// One background thread for slow work the event loop must never wait on (fix-list item
// 18): upstream HTTP lookups (weather, exchange rates), later thumbnails and folder reads.
//
// - Jobs run one at a time, in order, on a thread started lazily by the first submit().
// - Each job has a key; a key already queued or running is not queued again, so a burst of
//   requests for one thing costs one upstream call.
// - The queue is bounded (maxQueue); past it submit() says Full and the caller serves what
//   it has (a stale value, or "pending" to retry).
// - A job must not touch the database or any event-loop-only state; it fills its own
//   service's cache under that service's lock. An exception thrown by a job is logged and
//   swallowed (it would otherwise end the server).
// - stop() (also the destructor) finishes the running job, drops queued ones and joins.
//   AppContext stops it before any service it calls is destroyed.
class BackgroundWorker {
public:
    static constexpr std::size_t kDefaultMaxQueue = 32;

    explicit BackgroundWorker(std::string name, std::size_t maxQueue = kDefaultMaxQueue);
    ~BackgroundWorker();
    BackgroundWorker(const BackgroundWorker&) = delete;
    BackgroundWorker& operator=(const BackgroundWorker&) = delete;

    enum class Submit { Queued, Duplicate, Full, Stopped };
    Submit submit(const std::string& key, std::function<void()> job);

    // True while `key` is queued or running.
    bool busy(const std::string& key) const;
    // Nothing queued or running (tests poll this).
    bool idle() const;
    std::size_t queued() const;

    void stop();

    const std::string& name() const { return name_; }

private:
    struct Job {
        std::string key;
        std::function<void()> run;
    };
    void loop();

    std::string name_;
    std::size_t maxQueue_;
    mutable std::mutex mutex_;
    std::condition_variable cv_;
    std::deque<Job> queue_;
    std::set<std::string> keys_;  // queued or running
    bool running_ = false;
    bool stopping_ = false;
    bool started_ = false;
    std::thread thread_;
};

} // namespace forge
