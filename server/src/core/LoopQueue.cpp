#include "LoopQueue.h"

#include "../util/Logger.h"

#include <sys/eventfd.h>
#include <unistd.h>

#include <cstdint>
#include <exception>

namespace forge {

LoopQueue::LoopQueue() : fd_(eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC)) {
    if (!fd_) Logger::error("http", "LoopQueue: eventfd failed", {});
}

void LoopQueue::post(std::function<void()> task) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        tasks_.push_back(std::move(task));
    }
    if (fd_) {
        uint64_t one = 1;
        // A full counter (never in practice) still leaves the fd readable.
        [[maybe_unused]] auto n = ::write(fd_.get(), &one, sizeof(one));
    }
}

int LoopQueue::drain() {
    if (fd_) {
        uint64_t count = 0;
        [[maybe_unused]] auto n = ::read(fd_.get(), &count, sizeof(count));
    }
    std::deque<std::function<void()>> batch;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        batch.swap(tasks_);
    }
    int ran = 0;
    for (auto& task : batch) {
        try {
            task();
        } catch (const std::exception& e) {
            Logger::error("http", "LoopQueue task threw", {{"error", std::string(e.what())}});
        } catch (...) {
            Logger::error("http", "LoopQueue task threw", {});
        }
        ++ran;
    }
    return ran;
}

} // namespace forge
