#include "DownloadsHandler.h"

#include <fcntl.h>
#include "Connection.h"
#include "HttpResponse.h"
#include "../util/FileUtil.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>

namespace forge {

namespace fs = std::filesystem;

namespace {

std::string escapeHtml(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (char c : s) {
        switch (c) {
            case '&': out += "&amp;"; break;
            case '<': out += "&lt;"; break;
            case '>': out += "&gt;"; break;
            case '"': out += "&quot;"; break;
            case '\'': out += "&#39;"; break;
            default: out += c;
        }
    }
    return out;
}

std::string humanSize(std::uintmax_t bytes) {
    char buf[32];
    if (bytes >= 1024ULL * 1024) {
        std::snprintf(buf, sizeof(buf), "%.1f MB", static_cast<double>(bytes) / (1024.0 * 1024.0));
    } else if (bytes >= 1024) {
        std::snprintf(buf, sizeof(buf), "%.0f KB", static_cast<double>(bytes) / 1024.0);
    } else {
        std::snprintf(buf, sizeof(buf), "%ju B", bytes);
    }
    return buf;
}

std::string formatTime(std::int64_t t) {
    std::time_t tt = static_cast<std::time_t>(t);
    std::tm tm{};
    localtime_r(&tt, &tm);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M", &tm);
    return buf;
}

std::int64_t toEpochSeconds(fs::file_time_type ft) {
    auto sys = std::chrono::time_point_cast<std::chrono::seconds>(
        ft - fs::file_time_type::clock::now() + std::chrono::system_clock::now());
    return sys.time_since_epoch().count();
}

bool endsWith(const std::string& s, const std::string& suffix) {
    return s.size() >= suffix.size() &&
           s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool isForgeApk(const std::string& name) {
    return name.rfind("forge-", 0) == 0 && endsWith(name, ".apk") &&
           name != DownloadsHandler::kLatestApk;
}

} // namespace

bool DownloadsHandler::isSafeName(const std::string& name) {
    if (name.empty() || name.size() > 255) return false;
    if (name[0] == '.') return false;
    if (name.find('/') != std::string::npos) return false;
    if (name.find('\\') != std::string::npos) return false;
    if (name.find('\0') != std::string::npos) return false;
    if (name.find("..") != std::string::npos) return false;
    for (char ch : name) {
        const auto c = static_cast<unsigned char>(ch);
        if (c < 0x20 || c == 0x7f || ch == '"') return false;
    }
    return true;
}

std::vector<DownloadsHandler::Entry> DownloadsHandler::list(const std::string& dir) {
    std::vector<Entry> out;
    std::error_code ec;
    if (dir.empty() || !fs::is_directory(dir, ec)) return out;
    for (const auto& de : fs::directory_iterator(dir, ec)) {
        std::error_code e2;
        std::string name = de.path().filename().string();
        if (!isSafeName(name)) continue;
        if (!de.is_regular_file(e2)) continue;  // follows symlinks; subfolders skipped
        Entry entry;
        entry.name = name;
        entry.size = de.file_size(e2);
        if (e2) continue;
        auto mt = de.last_write_time(e2);
        if (e2) continue;
        entry.mtime = toEpochSeconds(mt);
        out.push_back(std::move(entry));
    }
    std::sort(out.begin(), out.end(), [](const Entry& a, const Entry& b) {
        if (a.mtime != b.mtime) return a.mtime > b.mtime;
        return a.name < b.name;
    });
    return out;
}

std::string DownloadsHandler::latestApk(const std::string& dir) {
    for (const auto& e : list(dir)) {  // newest first
        if (isForgeApk(e.name)) return e.name;
    }
    return "";
}

std::string DownloadsHandler::renderListing(const std::vector<Entry>& entries) {
    std::string latest;
    for (const auto& e : entries) {
        if (isForgeApk(e.name)) { latest = e.name; break; }
    }

    std::string html =
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        "<title>Forge downloads</title><style>"
        "body{font-family:system-ui,sans-serif;margin:0 auto;max-width:40rem;padding:1.5rem;"
        "background:#10161f;color:#e8ecf2}"
        "a{color:#9cc3ff}h1{font-size:1.4rem}"
        ".latest{display:block;padding:1rem;border-radius:.5rem;background:#1b365d;"
        "color:#fff;text-decoration:none;font-weight:600;margin:1rem 0}"
        "table{width:100%;border-collapse:collapse}td{padding:.5rem .25rem;"
        "border-bottom:1px solid #2a3442;vertical-align:top}td.n{word-break:break-all}"
        "td.r{text-align:right;white-space:nowrap;color:#a9b4c2}"
        "</style></head><body><h1>Forge downloads</h1>";

    if (!latest.empty()) {
        html += "<a class=\"latest\" href=\"/downloads/";
        html += kLatestApk;
        html += "\">Download the latest phone app (" + escapeHtml(latest) + ")</a>";
    } else {
        html += "<p>No phone app build here yet.</p>";
    }

    if (!entries.empty()) {
        html += "<table>";
        for (const auto& e : entries) {
            std::string n = escapeHtml(e.name);
            html += "<tr><td class=\"n\"><a href=\"/downloads/" + n + "\">" + n + "</a></td>";
            html += "<td class=\"r\">" + humanSize(e.size) + "</td>";
            html += "<td class=\"r\">" + formatTime(e.mtime) + "</td></tr>";
        }
        html += "</table>";
    }
    html += "<p><a href=\"/\">Back to Forge</a></p></body></html>";
    return html;
}

void DownloadsHandler::serveListing(RequestContext& ctx, const std::string& dir) {
    std::error_code ec;
    if (dir.empty() || !fs::is_directory(dir, ec)) {
        ctx.respond(HttpResponse::notFound("Downloads folder not set up (downloads_path)"));
        return;
    }
    auto resp = HttpResponse::fileContent(renderListing(list(dir)), "text/html; charset=utf-8");
    resp.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(resp));
}

void DownloadsHandler::serveFile(RequestContext& ctx, const std::string& dir,
                                 const std::string& name) {
    if (!isSafeName(name)) {
        ctx.respond(HttpResponse::badRequest("Invalid file name"));
        return;
    }

    if (name == kLatestApk) {
        std::string latest = latestApk(dir);
        if (latest.empty()) {
            ctx.respond(HttpResponse::notFound("No phone app build yet"));
            return;
        }
        HttpResponse resp;
        resp.statusCode = 302;
        resp.statusText = "Found";
        resp.setHeader("Location", "/downloads/" + latest);
        resp.setHeader("Cache-Control", "no-store");
        ctx.respond(std::move(resp));
        return;
    }

    std::string path = FileUtil::sanitizePath("/" + name, dir);
    std::error_code ec;
    if (dir.empty() || path.empty() || !fs::is_regular_file(path, ec)) {
        ctx.respond(HttpResponse::notFound());
        return;
    }
    auto size = fs::file_size(path, ec);
    if (ec) {
        ctx.respond(HttpResponse::notFound());
        return;
    }

    UniqueFd fd(::open(path.c_str(), O_RDONLY | O_CLOEXEC));
    if (!fd) {
        ctx.respond(HttpResponse::serverError("Failed to read file"));
        return;
    }

    std::string mime = endsWith(name, ".apk") ? "application/vnd.android.package-archive"
                                              : FileUtil::getMimeType(path);
    HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setHeader("Content-Type", mime);
    resp.setHeader("Content-Disposition", HttpResponse::contentDisposition("attachment", name));
    resp.setHeader("Cache-Control", "no-cache");
    ctx.respondStreamingFd(std::move(resp), std::move(fd), 0, static_cast<int64_t>(size));
}

} // namespace forge
