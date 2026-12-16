#pragma once

#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <unordered_map>

namespace forge {

class MultipartStream;
struct SpooledUpload;

struct HttpRequest {
    std::string method;        // "GET", "POST", etc.
    std::string path;          // URL-decoded, no query string
    std::string rawUri;        // Original URI from request line
    std::string queryString;   // raw query string after '?'
    std::string httpVersion;   // "HTTP/1.1" or "HTTP/1.0"

    std::unordered_map<std::string, std::string> headers;      // lowercase keys
    std::unordered_map<std::string, std::string> queryParams;  // URL-decoded
    std::string body;
    // Set instead of `body` for a streamed single-shot upload (fix-list item 30): the file
    // part is already in a temp file. Shared so HttpRequest stays copyable; the last owner
    // deletes the temp file unless FileService took it.
    std::shared_ptr<SpooledUpload> upload;

    std::string getHeader(const std::string& name) const;
    bool hasHeader(const std::string& name) const;
    int64_t contentLength() const;
    bool isKeepAlive() const;
    // `path` as it may be written to a log (S-12): a share-link token
    // (/api/v1/files/shared/<token>) becomes "<token>". Every log line that names the
    // request path uses this, never `path` itself.
    std::string pathForLog() const;
};

class HttpParser {
public:
    // Percent-decode one query or path component (+ as space when asked).
    static std::string urlDecode(const std::string& input, bool plusAsSpace = false);

    enum class State { RequestLine, Headers, Body, Complete, Error };

    size_t feed(std::span<const char> data);
    HttpParser();
    ~HttpParser();
    HttpParser(HttpParser&&) noexcept;
    HttpParser& operator=(HttpParser&&) noexcept;

    // Directory for streamed upload temp files (kept across reset()). Empty: the system
    // temp dir (MultipartStream::defaultSpoolDir).
    void setUploadSpoolDir(std::string dir) { uploadSpoolDir_ = std::move(dir); }

    State state() const;
    bool isComplete() const;
    bool isError() const;
    const HttpRequest& request() const;
    const std::string& errorMessage() const;
    void reset();

    // Fix list 31: the headers are in, the body isn't, and an HTTP/1.1 client asked for
    // `Expect: 100-continue` (curl does for bodies over 1 MB). The server answers
    // `100 Continue` or a final error before the client sends the body.
    bool expectsContinue() const;

private:
    static constexpr size_t MAX_REQUEST_LINE = 8192;
    static constexpr size_t MAX_HEADER_LINE = 8192;
    static constexpr size_t MAX_HEADER_COUNT = 100;
    static constexpr size_t MAX_HEADERS_TOTAL = 65536;
public:
    // Body caps. A connection holds its body in memory before the handler runs, so most
    // routes get a small cap. Chunked upload sends 5 MB chunks
    // (constants::DEFAULT_UPLOAD_CHUNK_SIZE) and avatars are at most 5 MB, so 8 MiB covers
    // every route but the single-shot file upload. That one (web and phone send files
    // under 10 MB through it, bigger ones in chunks) keeps the old 50 MB, and its
    // multipart body is streamed to a temp file in 64 KB writes instead of held in memory
    // (MultipartStream). Without a multipart boundary it can't stream, so it gets 8 MiB.
    static constexpr size_t MAX_BODY_SIZE = 8 * 1024 * 1024;           // 8 MiB
    static constexpr size_t MAX_UPLOAD_BODY_SIZE = 52428800;           // 50 MB
    static constexpr const char* kSingleShotUploadPath = "/api/v1/files/upload";
    static size_t bodyCapFor(const std::string& method, const std::string& path);
private:

    State state_ = State::RequestLine;
    HttpRequest request_;
    std::string lineBuffer_;
    size_t headerCount_ = 0;
    size_t headersTotalSize_ = 0;
    int64_t bodyBytesRemaining_ = 0;
    std::string errorMessage_;
    std::unique_ptr<MultipartStream> multipart_;  // set while streaming an upload body
    std::string uploadSpoolDir_;

    size_t parseRequestLine(const char* data, size_t length);
    size_t parseHeaders(const char* data, size_t length);
    size_t parseBody(const char* data, size_t length);
    bool processRequestLine(const std::string& line);
    bool processHeaderLine(const std::string& line);
    void finalizeHeaders();
    void setError(const std::string& message);
    std::string consumeLine();

    static void parseQueryString(const std::string& qs,
                                 std::unordered_map<std::string, std::string>& params);
};

} // namespace forge
