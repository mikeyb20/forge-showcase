#pragma once

#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

namespace forge {

template<typename T, typename E = std::string>
class Result {
public:
    static Result ok(T value) { return Result(std::move(value)); }
    static Result err(E error) { return Result(ErrorTag{}, std::move(error)); }

    bool isOk() const { return value_.has_value(); }
    bool isErr() const { return !value_.has_value(); }
    const T& value() const {
        if (!value_.has_value()) throw std::logic_error("Result::value() called on error result");
        return *value_;
    }
    T&& takeValue() {
        if (!value_.has_value()) throw std::logic_error("Result::takeValue() called on error result");
        return std::move(*value_);
    }
    const E& error() const { return error_; }

    explicit operator bool() const { return value_.has_value(); }

private:
    struct ErrorTag {};
    Result(T value) : value_(std::move(value)) {}
    Result(ErrorTag, E error) : error_(std::move(error)) {}

    std::optional<T> value_;
    E error_;
};

// Void specialization for operations with no return value
template<typename E>
class Result<void, E> {
public:
    static Result ok() { return Result(true); }
    static Result err(E error) { return Result(std::move(error)); }
    bool isOk() const { return ok_; }
    bool isErr() const { return !ok_; }
    const E& error() const { return error_; }
    explicit operator bool() const { return ok_; }
private:
    Result(bool ok) : ok_(ok) {}
    Result(E error) : error_(std::move(error)), ok_(false) {}
    E error_;
    bool ok_;
};

} // namespace forge
