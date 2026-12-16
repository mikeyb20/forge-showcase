#include "BackgroundWorker.h"

#include "Logger.h"

#include <exception>
#include <utility>

namespace forge {

BackgroundWorker::BackgroundWorker(std::string name, std::size_t maxQueue)
    : name_(std::move(name)), maxQueue_(maxQueue == 0 ? 1 : maxQueue) {}

BackgroundWorker::~BackgroundWorker() { stop(); }

BackgroundWorker::Submit BackgroundWorker::submit(const std::string& key,
                                                  std::function<void()> job) {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        if (stopping_) return Submit::Stopped;
        if (keys_.count(key)) return Submit::Duplicate;
        if (queue_.size() >= maxQueue_) {
            Logger::warn("worker", "Background queue full; job not queued",
                         {{"worker", name_}, {"key", key}});
            return Submit::Full;
        }
        keys_.insert(key);
        queue_.push_back(Job{key, std::move(job)});
        if (!started_) {
            started_ = true;
            thread_ = std::thread([this] { loop(); });
        }
    }
    cv_.notify_one();
    return Submit::Queued;
}

bool BackgroundWorker::busy(const std::string& key) const {
    std::lock_guard<std::mutex> lk(mutex_);
    return keys_.count(key) > 0;
}

bool BackgroundWorker::idle() const {
    std::lock_guard<std::mutex> lk(mutex_);
    return queue_.empty() && !running_;
}

std::size_t BackgroundWorker::queued() const {
    std::lock_guard<std::mutex> lk(mutex_);
    return queue_.size();
}

void BackgroundWorker::stop() {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        if (stopping_ && !thread_.joinable()) return;
        stopping_ = true;
        for (const auto& j : queue_) keys_.erase(j.key);
        queue_.clear();
    }
    cv_.notify_all();
    if (thread_.joinable()) thread_.join();
}

void BackgroundWorker::loop() {
    for (;;) {
        Job job;
        {
            std::unique_lock<std::mutex> lk(mutex_);
            cv_.wait(lk, [this] { return stopping_ || !queue_.empty(); });
            if (stopping_) return;
            job = std::move(queue_.front());
            queue_.pop_front();
            running_ = true;
        }
        try {
            job.run();
        } catch (const std::exception& e) {
            Logger::error("worker", "Background job threw",
                          {{"worker", name_}, {"key", job.key}, {"error", std::string(e.what())}});
        } catch (...) {
            Logger::error("worker", "Background job threw a non-standard exception",
                          {{"worker", name_}, {"key", job.key}});
        }
        std::lock_guard<std::mutex> lk(mutex_);
        keys_.erase(job.key);
        running_ = false;
    }
}

} // namespace forge
