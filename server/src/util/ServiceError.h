#pragma once

#include "Result.h"

#include <string>
#include <utility>

namespace forge {

enum class ErrorCode {
    NotFound,
    Forbidden,
    BadRequest,
    Unauthorized,
    Conflict,
    PayloadTooLarge,
    TooManyRequests,
    BadGateway,
    ServiceUnavailable,
    Internal
};

struct ServiceError {
    ErrorCode code{ErrorCode::Internal};
    std::string message;
    // > 0: mapServiceError() adds "Retry-After: <seconds>" to the response.
    int retryAfterSeconds = 0;

    ServiceError() = default;
    ServiceError(ErrorCode c, std::string msg) : code(c), message(std::move(msg)) {}

    static ServiceError notFound(std::string msg) { return {ErrorCode::NotFound, std::move(msg)}; }
    static ServiceError unauthorized(std::string msg) { return {ErrorCode::Unauthorized, std::move(msg)}; }
    static ServiceError forbidden(std::string msg) { return {ErrorCode::Forbidden, std::move(msg)}; }
    static ServiceError badRequest(std::string msg) { return {ErrorCode::BadRequest, std::move(msg)}; }
    static ServiceError conflict(std::string msg) { return {ErrorCode::Conflict, std::move(msg)}; }
    static ServiceError payloadTooLarge(std::string msg) { return {ErrorCode::PayloadTooLarge, std::move(msg)}; }
    static ServiceError tooManyRequests(std::string msg) { return {ErrorCode::TooManyRequests, std::move(msg)}; }
    static ServiceError badGateway(std::string msg) { return {ErrorCode::BadGateway, std::move(msg)}; }
    static ServiceError serviceUnavailable(std::string msg) { return {ErrorCode::ServiceUnavailable, std::move(msg)}; }
    static ServiceError internal(std::string msg) { return {ErrorCode::Internal, std::move(msg)}; }

    // Copy of this error that asks the client to retry after `seconds`.
    ServiceError withRetryAfter(int seconds) const {
        ServiceError e = *this;
        e.retryAfterSeconds = seconds;
        return e;
    }
};

// Convenience aliases
template<typename T>
using SvcResult = Result<T, ServiceError>;

} // namespace forge
