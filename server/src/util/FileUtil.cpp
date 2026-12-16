#include "FileUtil.h"
#include "StringUtil.h"

#include <filesystem>
#include <fstream>
#include <functional>
#include <unordered_map>

#include <sys/stat.h>

namespace forge {

std::string FileUtil::getMimeType(const std::string& path) {
    static const std::unordered_map<std::string, std::string> mimeTypes = {
        {".html",  "text/html; charset=utf-8"},
        {".css",   "text/css; charset=utf-8"},
        {".js",    "application/javascript; charset=utf-8"},
        {".json",  "application/json; charset=utf-8"},
        {".png",   "image/png"},
        {".jpg",   "image/jpeg"},
        {".jpeg",  "image/jpeg"},
        {".gif",   "image/gif"},
        {".svg",   "image/svg+xml"},
        {".ico",   "image/x-icon"},
        {".webp",  "image/webp"},
        {".mp3",   "audio/mpeg"},
        {".mp4",   "video/mp4"},
        {".webm",  "video/webm"},
        {".woff",  "font/woff"},
        {".woff2", "font/woff2"},
        {".ttf",   "font/ttf"},
        {".txt",   "text/plain; charset=utf-8"},
        {".md",    "text/markdown; charset=utf-8"},
        {".pdf",   "application/pdf"},
        {".wasm",  "application/wasm"},
        {".data",  "application/octet-stream"},
        {".zip",   "application/zip"},
        {".ogg",   "audio/ogg"},
        {".flac",  "audio/flac"},
        {".wav",   "audio/wav"},
        {".aac",   "audio/aac"},
        {".m4a",   "audio/mp4"},
        {".opus",  "audio/opus"},
        {".mkv",   "video/x-matroska"},
        {".avi",   "video/x-msvideo"},
        {".mov",   "video/quicktime"},
    };

    // Find last '/' to get filename portion
    auto lastSlash = path.rfind('/');
    std::string filename = (lastSlash != std::string::npos) ? path.substr(lastSlash + 1) : path;

    // Find last '.' in the filename
    auto lastDot = filename.rfind('.');
    if (lastDot == std::string::npos) {
        return "application/octet-stream";
    }

    std::string ext = StringUtil::toLower(filename.substr(lastDot));

    auto it = mimeTypes.find(ext);
    if (it != mimeTypes.end()) {
        return it->second;
    }
    return "application/octet-stream";
}

std::string FileUtil::sanitizePath(const std::string& requestPath, const std::string& rootDir) {
    // Reject null bytes
    if (requestPath.find('\0') != std::string::npos) {
        return "";
    }

    std::string combined = rootDir + requestPath;
    std::filesystem::path resolved = std::filesystem::weakly_canonical(combined);
    std::filesystem::path root = std::filesystem::weakly_canonical(rootDir);

    // Verify the resolved path starts with the root directory
    std::string resolvedStr = resolved.string();
    std::string rootStr = root.string();

    if (resolvedStr.substr(0, rootStr.size()) != rootStr) {
        return "";
    }

    // Ensure the match is at a directory boundary, not a prefix of a sibling dir
    // e.g. root="/srv/storage" must not match "/srv/storage_evil/file"
    if (resolvedStr.size() > rootStr.size() && resolvedStr[rootStr.size()] != '/') {
        return "";
    }

    return resolvedStr;
}

void FileUtil::ensureDirectory(const std::string& path) {
    std::filesystem::path p(path);
    if (p.has_parent_path()) {
        std::filesystem::create_directories(p.parent_path());
    }
}

bool FileUtil::writeChunked(const std::string& path, const unsigned char* data,
                             size_t length, size_t chunkSize) {
    ensureDirectory(path);

    std::ofstream file(path, std::ios::binary | std::ios::trunc);
    if (!file) {
        return false;
    }

    size_t offset = 0;
    while (offset < length) {
        size_t toWrite = std::min(chunkSize, length - offset);
        file.write(reinterpret_cast<const char*>(data + offset),
                   static_cast<std::streamsize>(toWrite));
        if (!file) {
            return false;
        }
        offset += toWrite;
    }

    return true;
}

std::string FileUtil::computeETag(const std::string& filePath) {
    struct stat st;
    if (stat(filePath.c_str(), &st) != 0) return "";

    std::string raw = std::to_string(st.st_ino) + "-"
                    + std::to_string(st.st_size) + "-"
                    + std::to_string(st.st_mtim.tv_sec);

    size_t hash = std::hash<std::string>{}(raw);
    return "\"" + std::to_string(hash) + "\"";
}

// Detect content category from magic bytes. Returns "image", "audio", "video", "document", or "".
static std::string detectCategory(const unsigned char* data, size_t size) {
    if (size < 4) return "";

    // Images: PNG, JPEG, GIF, WebP, BMP
    if (size >= 8 && data[0] == 0x89 && data[1] == 'P' && data[2] == 'N' && data[3] == 'G') return "image";
    if (data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF) return "image";
    if (data[0] == 'G' && data[1] == 'I' && data[2] == 'F' && data[3] == '8') return "image";
    if (size >= 12 && data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F' &&
        data[8] == 'W' && data[9] == 'E' && data[10] == 'B' && data[11] == 'P') return "image";
    if (data[0] == 'B' && data[1] == 'M') return "image";

    // Audio: MP3 (ID3 tag or sync word), FLAC, OGG, WAV
    if (data[0] == 'I' && data[1] == 'D' && data[2] == '3') return "audio";
    if (data[0] == 0xFF && (data[1] & 0xE0) == 0xE0) return "audio";  // MP3 sync
    if (data[0] == 'f' && data[1] == 'L' && data[2] == 'a' && data[3] == 'C') return "audio";
    if (data[0] == 'O' && data[1] == 'g' && data[2] == 'g' && data[3] == 'S') return "audio";
    if (size >= 12 && data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F' &&
        data[8] == 'W' && data[9] == 'A' && data[10] == 'V' && data[11] == 'E') return "audio";

    // Video: MP4/MOV (ftyp box), AVI, MKV/WebM
    if (size >= 8 && data[4] == 'f' && data[5] == 't' && data[6] == 'y' && data[7] == 'p') return "video";
    if (size >= 12 && data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F' &&
        data[8] == 'A' && data[9] == 'V' && data[10] == 'I' && data[11] == ' ') return "video";
    if (data[0] == 0x1A && data[1] == 0x45 && data[2] == 0xDF && data[3] == 0xA3) return "video";

    // Documents: PDF, ZIP
    if (data[0] == '%' && data[1] == 'P' && data[2] == 'D' && data[3] == 'F') return "document";
    if (data[0] == 'P' && data[1] == 'K' && data[2] == 0x03 && data[3] == 0x04) return "document";

    return "";
}

static std::string mimeCategory(const std::string& mime) {
    if (mime.compare(0, 6, "image/") == 0) return "image";
    if (mime.compare(0, 6, "audio/") == 0) return "audio";
    if (mime.compare(0, 6, "video/") == 0) return "video";
    if (mime == "application/pdf" || mime == "application/zip") return "document";
    return "";
}

bool FileUtil::verifyMimeType(const unsigned char* data, size_t size, const std::string& declaredMime) {
    std::string detected = detectCategory(data, size);
    if (detected.empty()) return true;  // Unknown content — allow

    std::string declared = mimeCategory(declaredMime);
    if (declared.empty()) return true;  // Unknown declared type — allow

    return detected == declared;
}

bool FileUtil::isInlineSafeMime(const std::string& mime) {
    if (mime.rfind("audio/", 0) == 0 || mime.rfind("video/", 0) == 0) return true;
    static const char* const kImages[] = {"image/png", "image/jpeg", "image/gif", "image/webp",
                                          "image/avif", "image/bmp", "application/pdf"};
    for (const char* ok : kImages) {
        if (mime == ok) return true;
    }
    return false;
}

bool FileUtil::isValidMimeToken(const std::string& mime) {
    if (mime.empty() || mime.size() > 127) return false;
    size_t slashes = 0;
    for (char c : mime) {
        if (c == '/') {
            ++slashes;
            continue;
        }
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                  c == '.' || c == '+' || c == '-' || c == '_';
        if (!ok) return false;
    }
    return slashes == 1 && mime.front() != '/' && mime.back() != '/';
}

std::string FileUtil::readFileRange(const std::string& filepath, int64_t start, int64_t length) {
    std::ifstream file(filepath, std::ios::binary);
    if (!file) throw std::runtime_error("Failed to read file");

    file.seekg(start);
    std::string data(static_cast<size_t>(length), '\0');
    file.read(data.data(), length);
    if (file.bad()) throw std::runtime_error("Failed to read file range");
    if (file.gcount() != length) throw std::runtime_error("Short read: file truncated on disk");
    return data;
}

} // namespace forge
