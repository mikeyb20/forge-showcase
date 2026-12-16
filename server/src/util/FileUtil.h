#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace forge {

class FileUtil {
public:
    static std::string getMimeType(const std::string& path);
    static std::string sanitizePath(const std::string& requestPath, const std::string& rootDir);

    // Read a byte range from a file on disk. Throws on failure.
    static std::string readFileRange(const std::string& filepath, int64_t start, int64_t length);

    // Write data to file in fixed-size chunks (default 64KB). Creates parent dirs.
    static bool writeChunked(const std::string& path, const unsigned char* data,
                             size_t length, size_t chunkSize = 65536);

    // Ensure parent directories exist for the given file path
    static void ensureDirectory(const std::string& path);

    // Compute an ETag from file inode + size + mtime
    static std::string computeETag(const std::string& filePath);

    // Verify that file content matches the declared MIME type category.
    // Returns true if the content is consistent or if the type is unknown.
    // Returns false only when detected category contradicts declared category.
    static bool verifyMimeType(const unsigned char* data, size_t size, const std::string& declaredMime);

    // User-uploaded bytes (security audit L6, finding S-1).
    // CSP for every response that carries bytes a user uploaded: the browser treats
    // the response as a sandboxed, script-free document even if it is HTML or SVG.
    static constexpr const char* kUserContentCsp =
        "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; "
        "style-src 'unsafe-inline'";
    // True for types a browser may render inline on Forge's origin without running
    // script: audio/*, video/*, raster images and PDF. HTML, SVG, XML and unknown
    // types are false and must be served as an attachment.
    static bool isInlineSafeMime(const std::string& mime);
    // True when `mime` is a plain "type/subtype" token (no parameters, spaces or
    // control characters), so it is safe to store and echo as Content-Type.
    static bool isValidMimeToken(const std::string& mime);

private:
    FileUtil() = delete;
};

} // namespace forge
