#include "HttpParser.h"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <stdexcept>

#include "../util/MultipartParser.h"
#include "../util/MultipartStream.h"
#include "../util/StringUtil.h"

namespace forge {

size_t HttpParser::bodyCapFor(const std::string& method, const std::string& path) {
    if (method == "POST" && path == kSingleShotUploadPath) return MAX_UPLOAD_BODY_SIZE;
    return MAX_BODY_SIZE;
}

// ─── HttpRequest ────────────────────────────────────────────

std::string HttpRequest::getHeader(const std::string& name) const {
    auto it = headers.find(StringUtil::toLower(name));
    return (it != headers.end()) ? it->second : std::string();
}

bool HttpRequest::hasHeader(const std::string& name) const {
    return headers.find(StringUtil::toLower(name)) != headers.end();
}

int64_t HttpRequest::contentLength() const {
    auto it = headers.find("content-length");
    if (it == headers.end()) return 0;
    auto val = forge::StringUtil::toInt64(it->second);
    if (!val.has_value()) return -1;
    return (*val >= 0) ? *val : -1;
}

std::string HttpRequest::pathForLog() const {
    static const std::string kShared = "/files/shared/";
    const size_t at = path.find(kShared);
    if (at == std::string::npos) return path;
    const size_t start = at + kShared.size();
    if (start >= path.size()) return path;
    const size_t end = path.find('/', start);
    return path.substr(0, start) + "<token>" +
           (end == std::string::npos ? std::string() : path.substr(end));
}

bool HttpRequest::isKeepAlive() const {
    auto it = headers.find("connection");
    if (it != headers.end()) {
        std::string val = StringUtil::toLower(it->second);
        if (val == "close") return false;
        if (val == "keep-alive") return true;
    }
    return httpVersion == "HTTP/1.1";
}

// ─── HttpParser ─────────────────────────────────────────────

HttpParser::HttpParser() = default;
HttpParser::~HttpParser() = default;
HttpParser::HttpParser(HttpParser&&) noexcept = default;
HttpParser& HttpParser::operator=(HttpParser&&) noexcept = default;

HttpParser::State HttpParser::state() const { return state_; }
bool HttpParser::isComplete() const { return state_ == State::Complete; }
bool HttpParser::isError() const { return state_ == State::Error; }
const HttpRequest& HttpParser::request() const { return request_; }
const std::string& HttpParser::errorMessage() const { return errorMessage_; }

bool HttpParser::expectsContinue() const {
    if (state_ != State::Body || request_.httpVersion != "HTTP/1.1") return false;
    auto it = request_.headers.find("expect");
    return it != request_.headers.end() && StringUtil::toLower(it->second) == "100-continue";
}

void HttpParser::reset() {
    state_ = State::RequestLine;
    request_ = HttpRequest{};
    lineBuffer_.clear();
    headerCount_ = 0;
    headersTotalSize_ = 0;
    bodyBytesRemaining_ = 0;
    errorMessage_.clear();
    multipart_.reset();
}

void HttpParser::setError(const std::string& message) {
    errorMessage_ = message;  // first: `message` may live in multipart_
    multipart_.reset();       // drops a half-written upload temp file
    request_.upload.reset();
    state_ = State::Error;
}

size_t HttpParser::feed(std::span<const char> data) {
    const char* ptr = data.data();
    size_t length = data.size();
    size_t totalConsumed = 0;

    while (totalConsumed < length && state_ != State::Complete && state_ != State::Error) {
        size_t consumed = 0;
        switch (state_) {
            case State::RequestLine:
                consumed = parseRequestLine(ptr + totalConsumed, length - totalConsumed);
                break;
            case State::Headers:
                consumed = parseHeaders(ptr + totalConsumed, length - totalConsumed);
                break;
            case State::Body:
                consumed = parseBody(ptr + totalConsumed, length - totalConsumed);
                break;
            default:
                return totalConsumed;
        }
        if (consumed == 0) break;
        totalConsumed += consumed;
    }

    return totalConsumed;
}

std::string HttpParser::consumeLine() {
    std::string line = std::move(lineBuffer_);
    lineBuffer_.clear();
    if (!line.empty() && line.back() == '\r') line.pop_back();
    return line;
}

size_t HttpParser::parseRequestLine(const char* data, size_t length) {
    size_t consumed = 0;

    for (size_t i = 0; i < length; ++i) {
        char c = data[i];
        consumed++;

        if (c == '\n') {
            std::string line = consumeLine();

            if (line.empty()) {
                // Skip leading blank lines (RFC 7230 3.5)
                continue;
            }

            if (!processRequestLine(line)) return consumed;
            state_ = State::Headers;
            return consumed;
        }

        lineBuffer_ += c;
        if (lineBuffer_.size() > MAX_REQUEST_LINE) {
            setError("Request line too long");
            return consumed;
        }
    }

    return consumed;
}

size_t HttpParser::parseHeaders(const char* data, size_t length) {
    size_t consumed = 0;

    for (size_t i = 0; i < length; ++i) {
        char c = data[i];
        consumed++;

        if (c == '\n') {
            std::string line = consumeLine();

            if (line.empty()) {
                // Empty line = end of headers
                finalizeHeaders();
                return consumed;
            }

            headersTotalSize_ += line.size();
            if (headersTotalSize_ > MAX_HEADERS_TOTAL) {
                setError("Headers too large");
                return consumed;
            }

            if (!processHeaderLine(line)) return consumed;
            continue;
        }

        lineBuffer_ += c;
        if (lineBuffer_.size() > MAX_HEADER_LINE) {
            setError("Header line too long");
            return consumed;
        }
    }

    return consumed;
}

size_t HttpParser::parseBody(const char* data, size_t length) {
    if (bodyBytesRemaining_ <= 0) {
        state_ = State::Complete;
        return 0;
    }

    size_t toRead = std::min(static_cast<size_t>(bodyBytesRemaining_), length);
    bodyBytesRemaining_ -= static_cast<int64_t>(toRead);

    if (multipart_) {
        if (!multipart_->feed(data, toRead)) {
            setError(multipart_->error());
            return toRead;
        }
        if (bodyBytesRemaining_ == 0) {
            if (!multipart_->finish()) {
                setError(multipart_->error());
                return toRead;
            }
            request_.upload = multipart_->take();
            multipart_.reset();
            state_ = State::Complete;
        }
        return toRead;
    }

    request_.body.append(data, toRead);
    if (bodyBytesRemaining_ == 0) {
        state_ = State::Complete;
    }

    return toRead;
}

bool HttpParser::processRequestLine(const std::string& line) {
    // Format: METHOD SP URI SP HTTP-Version
    auto sp1 = line.find(' ');
    if (sp1 == std::string::npos) {
        setError("Malformed request line: missing method separator");
        return false;
    }

    auto sp2 = line.find(' ', sp1 + 1);
    if (sp2 == std::string::npos) {
        setError("Malformed request line: missing HTTP version");
        return false;
    }

    request_.method = line.substr(0, sp1);
    std::string uri = line.substr(sp1 + 1, sp2 - sp1 - 1);
    request_.httpVersion = line.substr(sp2 + 1);

    if (request_.httpVersion != "HTTP/1.0" && request_.httpVersion != "HTTP/1.1") {
        setError("Unsupported HTTP version: " + request_.httpVersion);
        return false;
    }

    request_.rawUri = uri;

    // Split URI into path and query string
    auto qpos = uri.find('?');
    std::string rawPath;
    if (qpos != std::string::npos) {
        rawPath = uri.substr(0, qpos);
        request_.queryString = uri.substr(qpos + 1);
        parseQueryString(request_.queryString, request_.queryParams);
    } else {
        rawPath = uri;
    }

    // URL-decode the path
    request_.path = urlDecode(rawPath, false);

    // Validate path: no null bytes
    if (request_.path.find('\0') != std::string::npos) {
        setError("Null byte in request path");
        return false;
    }

    // Validate path: no directory traversal
    // Check decoded path for ".." segments
    if (request_.path.find("..") != std::string::npos) {
        setError("Path traversal attempt detected");
        return false;
    }

    return true;
}

bool HttpParser::processHeaderLine(const std::string& line) {
    auto colon = line.find(':');
    if (colon == std::string::npos) {
        setError("Malformed header line: missing colon");
        return false;
    }

    headerCount_++;
    if (headerCount_ > MAX_HEADER_COUNT) {
        setError("Too many headers");
        return false;
    }

    std::string name = StringUtil::toLower(line.substr(0, colon));

    // Trim leading OWS (SP / HTAB) from value per RFC 7230
    size_t valueStart = colon + 1;
    while (valueStart < line.size() && (line[valueStart] == ' ' || line[valueStart] == '\t')) valueStart++;
    std::string value = line.substr(valueStart);
    // Trim trailing OWS
    while (!value.empty() && (value.back() == ' ' || value.back() == '\t')) value.pop_back();

    // Merge duplicate headers with ", " separator
    auto it = request_.headers.find(name);
    if (it != request_.headers.end()) {
        it->second += ", " + value;
    } else {
        request_.headers[name] = value;
    }

    return true;
}

void HttpParser::finalizeHeaders() {
    int64_t cl = request_.contentLength();

    // Check for unsupported Transfer-Encoding
    auto te = request_.headers.find("transfer-encoding");
    if (te != request_.headers.end()) {
        setError("Transfer-Encoding not supported");
        return;
    }

    if (cl < 0) {
        setError("Invalid Content-Length");
        return;
    }

    size_t cap = bodyCapFor(request_.method, request_.path);
    std::string boundary;
    if (cap == MAX_UPLOAD_BODY_SIZE) {
        auto ct = request_.headers.find("content-type");
        if (ct != request_.headers.end() &&
            StringUtil::toLower(ct->second).rfind("multipart/form-data", 0) == 0) {
            boundary = MultipartParser::extractBoundary(ct->second);
        }
        if (boundary.empty()) cap = MAX_BODY_SIZE;  // can't stream it, so keep it small
    }

    if (cl > static_cast<int64_t>(cap)) {
        setError("Body too large");
        return;
    }

    if (cl > 0) {
        if (!boundary.empty()) {
            multipart_ = std::make_unique<MultipartStream>(
                boundary, uploadSpoolDir_.empty() ? MultipartStream::defaultSpoolDir() : uploadSpoolDir_);
        } else {
            request_.body.reserve(static_cast<size_t>(cl));
        }
        bodyBytesRemaining_ = cl;
        state_ = State::Body;
    } else {
        state_ = State::Complete;
    }
}

// ─── Static Helpers ─────────────────────────────────────────

std::string HttpParser::urlDecode(const std::string& input, bool plusAsSpace) {
    std::string result;
    result.reserve(input.size());

    for (size_t i = 0; i < input.size(); ++i) {
        char c = input[i];
        if (c == '%' && i + 2 < input.size()) {
            char hi = input[i + 1];
            char lo = input[i + 2];
            auto hexVal = [](char ch) -> int {
                if (ch >= '0' && ch <= '9') return ch - '0';
                if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
                if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
                return -1;
            };
            int h = hexVal(hi);
            int l = hexVal(lo);
            if (h >= 0 && l >= 0) {
                result += static_cast<char>((h << 4) | l);
                i += 2;
                continue;
            }
        }
        if (plusAsSpace && c == '+') {
            result += ' ';
        } else {
            result += c;
        }
    }

    return result;
}

void HttpParser::parseQueryString(const std::string& qs,
                                  std::unordered_map<std::string, std::string>& params) {
    size_t pos = 0;
    while (pos < qs.size()) {
        size_t ampPos = qs.find('&', pos);
        if (ampPos == std::string::npos) ampPos = qs.size();

        std::string pair = qs.substr(pos, ampPos - pos);
        if (!pair.empty()) {
            auto eqPos = pair.find('=');
            if (eqPos != std::string::npos) {
                std::string key = urlDecode(pair.substr(0, eqPos), true);
                std::string value = urlDecode(pair.substr(eqPos + 1), true);
                params[key] = value;
            } else {
                params[urlDecode(pair, true)] = "";
            }
        }

        pos = ampPos + 1;
    }
}

} // namespace forge
