#include "MultipartStream.h"

#include "Constants.h"
#include "Crypto.h"
#include "MultipartParser.h"

#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <unistd.h>

namespace forge {

namespace {

constexpr const char* kTempPrefix = "upload-";

std::string toHex(const unsigned char* bytes, size_t len) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string out;
    out.reserve(len * 2);
    for (size_t i = 0; i < len; ++i) {
        out += digits[bytes[i] >> 4];
        out += digits[bytes[i] & 0x0f];
    }
    return out;
}

} // namespace

// ─── SpooledUpload ──────────────────────────────────────────

std::string SpooledUpload::takeTempPath() {
    std::string path = std::move(tempPath_);
    tempPath_.clear();
    return path;
}

SpooledUpload::~SpooledUpload() {
    if (!tempPath_.empty()) {
        std::error_code ec;
        std::filesystem::remove(tempPath_, ec);
    }
}

// ─── Spool directory ────────────────────────────────────────

std::string MultipartStream::defaultSpoolDir() {
    std::error_code ec;
    auto tmp = std::filesystem::temp_directory_path(ec);
    return (ec ? std::string("/tmp") : tmp.string()) + "/forge-uploads";
}

void MultipartStream::cleanSpoolDir(const std::string& dir) {
    // Only files an hour old, in case another server shares the directory.
    std::error_code ec;
    auto cutoff = std::filesystem::file_time_type::clock::now() - std::chrono::hours(1);
    for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
        std::error_code tEc;
        auto mtime = entry.last_write_time(tEc);
        if (tEc || mtime > cutoff) continue;
        if (entry.path().filename().string().rfind(kTempPrefix, 0) == 0) {
            std::error_code rmEc;
            std::filesystem::remove(entry.path(), rmEc);
        }
    }
}

// ─── MultipartStream ────────────────────────────────────────

MultipartStream::MultipartStream(std::string boundary, std::string spoolDir)
    : delimiter_("\r\n--" + boundary)
    , spoolDir_(std::move(spoolDir))
    , result_(std::make_shared<SpooledUpload>()) {
    // A body starts with "--boundary" (no CRLF in front); the CRLF makes the first
    // delimiter look like every other one.
    buf_ = "\r\n";
}

MultipartStream::~MultipartStream() {
    if (fd_ >= 0) ::close(fd_);
    // result_ (if not taken) deletes the temp file.
}

bool MultipartStream::fail(const std::string& message) {
    state_ = State::Error;
    error_ = message;
    if (fd_ >= 0) {
        ::close(fd_);
        fd_ = -1;
    }
    result_.reset();  // deletes the temp file
    return false;
}

bool MultipartStream::feed(const char* data, size_t len) {
    if (state_ == State::Error) return false;
    if (state_ == State::Done) return true;  // epilogue: ignored
    buf_.append(data, len);
    return process();
}

bool MultipartStream::finish() {
    if (state_ == State::Error) return false;
    if (state_ != State::Done) return fail("Malformed multipart body");
    return true;
}

bool MultipartStream::process() {
    while (true) {
        switch (state_) {
            case State::Preamble: {
                auto pos = buf_.find(delimiter_);
                if (pos == std::string::npos) {
                    // Keep only what could still be the start of the delimiter.
                    if (buf_.size() >= delimiter_.size()) {
                        buf_.erase(0, buf_.size() - (delimiter_.size() - 1));
                    }
                    return true;
                }
                buf_.erase(0, pos + delimiter_.size());
                state_ = State::AfterDelimiter;
                break;
            }
            case State::AfterDelimiter: {
                if (buf_.size() < 2) return true;
                if (buf_[0] == '-' && buf_[1] == '-') {
                    state_ = State::Done;
                    buf_.clear();
                    return true;
                }
                if (buf_[0] == '\r' && buf_[1] == '\n') buf_.erase(0, 2);
                state_ = State::Headers;
                break;
            }
            case State::Headers: {
                std::string block;
                if (buf_.size() >= 2 && buf_[0] == '\r' && buf_[1] == '\n') {
                    buf_.erase(0, 2);  // a part with no headers
                } else {
                    auto end = buf_.find("\r\n\r\n");
                    if (end == std::string::npos) {
                        if (buf_.size() > kMaxPartHeaders) return fail("Multipart part headers too large");
                        return true;
                    }
                    block = buf_.substr(0, end);
                    buf_.erase(0, end + 4);
                }
                if (!beginPart(block)) return false;
                state_ = State::Data;
                break;
            }
            case State::Data: {
                auto pos = buf_.find(delimiter_);
                if (pos == std::string::npos) {
                    // Everything but a possible partial delimiter at the end is part data.
                    size_t keep = delimiter_.size() - 1;
                    if (buf_.size() > keep) {
                        size_t n = buf_.size() - keep;
                        if (!emit(buf_.data(), n)) return false;
                        buf_.erase(0, n);
                    }
                    return true;
                }
                if (!emit(buf_.data(), pos)) return false;
                buf_.erase(0, pos + delimiter_.size());
                if (!endPart()) return false;
                state_ = State::AfterDelimiter;
                break;
            }
            case State::Done:
            case State::Error:
                return state_ == State::Done;
        }
    }
}

bool MultipartStream::beginPart(const std::string& headerBlock) {
    MultipartPart part;
    MultipartParser::parsePartHeaders(headerBlock, part);

    if (!part.filename.empty()) {
        if (result_->hasFile()) {
            sink_ = Sink::Discard;  // one file per upload, like the in-memory parser's pick
            return true;
        }
        std::error_code ec;
        std::filesystem::create_directories(spoolDir_, ec);
        std::string path = spoolDir_ + "/" + kTempPrefix + Crypto::randomHex(16);
        fd_ = ::open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
        if (fd_ < 0) return fail("Failed to store upload");
        result_->tempPath_ = path;
        result_->fieldName = part.name;
        result_->filename = part.filename;
        result_->contentType = part.contentType;
        fileBuf_.clear();
        fileBuf_.reserve(constants::FILE_CHUNK_SIZE);
        crypto_hash_sha256_init(&hash_);
        sink_ = Sink::File;
        return true;
    }

    if (result_->fields.size() >= kMaxFields) return fail("Too many multipart fields");
    sink_ = Sink::Field;
    fieldName_ = part.name;
    fieldValue_.clear();
    return true;
}

bool MultipartStream::emit(const char* data, size_t len) {
    if (len == 0) return true;
    switch (sink_) {
        case Sink::Discard:
            return true;
        case Sink::Field:
            if (fieldValue_.size() + len > kMaxFieldBytes) return fail("Multipart field too large");
            fieldValue_.append(data, len);
            return true;
        case Sink::File: {
            auto& up = *result_;
            if (up.head.size() < kHeadBytes) {
                up.head.append(data, std::min(len, kHeadBytes - up.head.size()));
            }
            crypto_hash_sha256_update(&hash_, reinterpret_cast<const unsigned char*>(data), len);
            up.size += static_cast<int64_t>(len);
            while (len > 0) {
                size_t room = constants::FILE_CHUNK_SIZE - fileBuf_.size();
                size_t n = std::min(room, len);
                fileBuf_.insert(fileBuf_.end(), data, data + n);
                data += n;
                len -= n;
                if (fileBuf_.size() == constants::FILE_CHUNK_SIZE && !flushFile()) return false;
            }
            return true;
        }
    }
    return true;
}

bool MultipartStream::flushFile() {
    size_t off = 0;
    while (off < fileBuf_.size()) {
        ssize_t n = ::write(fd_, fileBuf_.data() + off, fileBuf_.size() - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return fail("Failed to store upload");
        }
        off += static_cast<size_t>(n);
    }
    fileBuf_.clear();
    return true;
}

bool MultipartStream::endPart() {
    switch (sink_) {
        case Sink::File: {
            if (!flushFile()) return false;
            if (::close(fd_) != 0) {
                fd_ = -1;
                return fail("Failed to store upload");
            }
            fd_ = -1;
            unsigned char digest[crypto_hash_sha256_BYTES];
            crypto_hash_sha256_final(&hash_, digest);
            result_->sha256Hex = toHex(digest, sizeof(digest));
            break;
        }
        case Sink::Field:
            result_->fields.emplace(fieldName_, std::move(fieldValue_));
            fieldValue_.clear();
            break;
        case Sink::Discard:
            break;
    }
    sink_ = Sink::Discard;
    return true;
}

} // namespace forge
