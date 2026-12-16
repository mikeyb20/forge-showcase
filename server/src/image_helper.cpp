// forge-image-helper: decodes one untrusted image outside forge-server (audit S-07).
//
//   forge-image-helper thumb <maxDim> <orientation>   image bytes on stdin
//   forge-image-helper limits                         print the limits it runs under
//
// thumb answers on stdout with one header line and the encoded thumbnail:
//   FORGE-IMG 1 <width> <height> <mime> <origWidth> <origHeight> <bytes>\n<bytes...>
// Exit 0 ok, 1 not a decodable image, 2 bad arguments, 3 input too big or unreadable.
//
// forge-server starts it through process::run with an empty environment and a time
// limit (util/ImageHelper.cpp). Before reading any input the helper lowers its own
// limits for good: no new files or sockets, no child processes, no file writes, a CPU
// and (outside sanitizer builds) a memory cap. A decoder bug then crashes or stalls one
// thumbnail, and can't reach the database, the network or forge-server's memory.
#include "util/ImageDecode.h"

#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>

#if defined(__SANITIZE_ADDRESS__)
#define FORGE_HELPER_ASAN 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define FORGE_HELPER_ASAN 1
#endif
#endif

#ifdef FORGE_HELPER_ASAN
// The helper exits right after one image; a leak check at exit would need /proc and new
// files, which the limits below forbid.
extern "C" const char* __asan_default_options() { return "detect_leaks=0"; }
#endif

namespace {

constexpr size_t kMaxInput = 64UL * 1024 * 1024;  // ImageService stops at 50 MB
constexpr rlim_t kCpuSeconds = 30;
constexpr rlim_t kMaxAddressSpace = 2048UL * 1024 * 1024;  // 100 MP RGBA + buffers

struct Limit {
    int resource;
    const char* name;
    rlim_t value;
};

const Limit kLimits[] = {
    {RLIMIT_CPU, "cpu_seconds", kCpuSeconds},
    {RLIMIT_NOFILE, "open_files", 3},  // stdin, stdout, stderr: nothing new
    {RLIMIT_NPROC, "processes", 0},
    {RLIMIT_FSIZE, "file_bytes", 0},
    {RLIMIT_CORE, "core_bytes", 0},
#ifndef FORGE_HELPER_ASAN
    // AddressSanitizer reserves terabytes of shadow address space; Release builds only.
    {RLIMIT_AS, "address_space_bytes", kMaxAddressSpace},
#endif
};

bool applyLimits() {
    // A write to a regular file then fails with EFBIG instead of killing the helper
    // (forge-server always gives it pipes; this is for someone running it by hand).
    std::signal(SIGXFSZ, SIG_IGN);
    bool ok = prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0;
    for (const auto& l : kLimits) {
        rlimit r{l.value, l.value};  // hard limit too, so the decoder can't raise it back
        if (setrlimit(l.resource, &r) != 0) {
            std::fprintf(stderr, "setrlimit %s: %s\n", l.name, std::strerror(errno));
            ok = false;
        }
    }
    return ok;
}

bool writeAll(const void* data, size_t len) {
    const auto* p = static_cast<const char*>(data);
    while (len > 0) {
        ssize_t n = write(STDOUT_FILENO, p, len);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        p += n;
        len -= static_cast<size_t>(n);
    }
    return true;
}

int printLimits() {
    std::string out;
    for (const auto& l : kLimits) {
        rlimit r{};
        getrlimit(l.resource, &r);
        out += std::string(l.name) + "=" + std::to_string(r.rlim_cur) + "/" +
               std::to_string(r.rlim_max) + "\n";
    }
    out += "no_new_privs=" + std::to_string(prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0)) + "\n";
    return writeAll(out.data(), out.size()) ? 0 : 3;
}

bool readInput(std::vector<unsigned char>& buf) {
    buf.resize(kMaxInput + 1);
    size_t got = 0;
    while (got < buf.size()) {
        ssize_t n = read(STDIN_FILENO, buf.data() + got, buf.size() - got);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) return false;
        if (n == 0) break;
        got += static_cast<size_t>(n);
    }
    if (got > kMaxInput) return false;
    buf.resize(got);
    return true;
}

bool parseInt(const char* s, int lo, int hi, int& out) {
    char* end = nullptr;
    errno = 0;
    long v = std::strtol(s, &end, 10);
    if (errno != 0 || end == s || *end != '\0' || v < lo || v > hi) return false;
    out = static_cast<int>(v);
    return true;
}

int thumb(int maxDim, int orientation) {
    std::vector<unsigned char> in;
    if (!readInput(in)) return 3;
    int origW = 0, origH = 0;  // 0 0 = unknown, as before the helper
    if (!forge::ImageDecode::probeDimensions(in.data(), in.size(), origW, origH)) {
        origW = origH = 0;
    }
    auto img = forge::ImageDecode::resize(in.data(), in.size(), maxDim, orientation);
    if (img.data.empty()) return 1;
    const std::string head = "FORGE-IMG 1 " + std::to_string(img.width) + " " +
                             std::to_string(img.height) + " " + img.mimeType + " " +
                             std::to_string(origW) + " " + std::to_string(origH) + " " +
                             std::to_string(img.data.size()) + "\n";
    if (!writeAll(head.data(), head.size()) || !writeAll(img.data.data(), img.data.size())) {
        return 3;
    }
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    if (!applyLimits()) return 3;
    const std::string mode = argc > 1 ? argv[1] : "";
    if (mode == "limits" && argc == 2) return printLimits();
    int maxDim = 0, orientation = 0;
    if (mode != "thumb" || argc != 4 || !parseInt(argv[2], 1, 4096, maxDim) ||
        !parseInt(argv[3], 1, 8, orientation)) {
        std::fprintf(stderr, "usage: forge-image-helper thumb <maxDim> <orientation> < image\n"
                             "       forge-image-helper limits\n");
        return 2;
    }
    return thumb(maxDim, orientation);
}
