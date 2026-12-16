#pragma once

// Streaming multipart/form-data parser for the single-shot upload route (fix-list item 30).
//
// The HTTP parser hands it the request body as it arrives. The first part that carries a
// filename is written straight to a temp file in the spool directory through a 64 KB
// buffer (constants::FILE_CHUNK_SIZE), hashed as it goes; small text fields stay in memory.
// So a 50 MB upload costs one 64 KB buffer instead of the whole body, and the file is
// written once: FileService renames the temp file into place.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

#include <sodium.h>

namespace forge {

// The result of a streamed upload. Owns its temp file: the destructor deletes it unless
// takeTempPath() handed it on.
struct SpooledUpload {
    std::string fieldName;    // form name of the file part
    std::string filename;     // original filename
    std::string contentType;  // the part's Content-Type (may be empty)
    int64_t size = 0;
    std::string sha256Hex;
    std::string head;         // first bytes of the file, for the magic-byte MIME check
    std::unordered_map<std::string, std::string> fields;  // text parts by name (first wins)

    bool hasFile() const { return !tempPath_.empty(); }
    const std::string& tempPath() const { return tempPath_; }
    // Hand the temp file on (the caller now deletes or moves it).
    std::string takeTempPath();

    SpooledUpload() = default;
    SpooledUpload(const SpooledUpload&) = delete;
    SpooledUpload& operator=(const SpooledUpload&) = delete;
    ~SpooledUpload();

private:
    friend class MultipartStream;
    std::string tempPath_;
};

class MultipartStream {
public:
    static constexpr size_t kHeadBytes = 4096;          // kept for the MIME sniff
    static constexpr size_t kMaxPartHeaders = 16384;    // one part's header block
    static constexpr size_t kMaxFieldBytes = 65536;     // one text field
    static constexpr size_t kMaxFields = 32;

    MultipartStream(std::string boundary, std::string spoolDir);
    ~MultipartStream();
    MultipartStream(const MultipartStream&) = delete;
    MultipartStream& operator=(const MultipartStream&) = delete;

    // Feed body bytes. False once the body is malformed or the temp file can't be written.
    bool feed(const char* data, size_t len);
    // The body is complete. False unless the closing boundary was seen.
    bool finish();
    const std::string& error() const { return error_; }

    // After finish(): the upload (file may be absent when no part had a filename).
    std::shared_ptr<SpooledUpload> take() { return std::move(result_); }

    // Where temp files go when the caller has no directory: <system temp>/forge-uploads.
    // The server uses <storage_path>/tmp/uploads so the final move is a same-disk rename.
    static std::string defaultSpoolDir();
    // Remove temp files a crash left in `dir`, older than an hour (called at startup).
    static void cleanSpoolDir(const std::string& dir);

private:
    enum class State { Preamble, AfterDelimiter, Headers, Data, Done, Error };
    enum class Sink { File, Field, Discard };

    bool fail(const std::string& message);
    bool process();
    bool beginPart(const std::string& headerBlock);
    bool emit(const char* data, size_t len);
    bool endPart();
    bool flushFile();

    std::string delimiter_;  // "\r\n--" + boundary
    std::string spoolDir_;
    State state_ = State::Preamble;
    std::string buf_;
    std::string error_;

    Sink sink_ = Sink::Discard;
    std::string fieldName_;
    std::string fieldValue_;

    int fd_ = -1;
    std::vector<char> fileBuf_;
    crypto_hash_sha256_state hash_{};
    std::shared_ptr<SpooledUpload> result_;
};

} // namespace forge
