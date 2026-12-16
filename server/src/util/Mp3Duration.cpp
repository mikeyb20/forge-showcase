#include "Mp3Duration.h"

#include "ByteOrder.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>

namespace forge::mp3 {

namespace {

// [MPEG1 | MPEG2/2.5][Layer I, II, III][bitrate index], kbps. 0 = free/bad.
constexpr int kBitrates[2][3][16] = {
    {
        {0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0},
        {0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0},
        {0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0},
    },
    {
        {0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0},
        {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0},
        {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0},
    },
};

// [MPEG1, MPEG2, MPEG2.5][sample-rate index]
constexpr int kSampleRates[3][3] = {
    {44100, 48000, 32000},
    {22050, 24000, 16000},
    {11025, 12000, 8000},
};

bool sameStream(const FrameHeader& a, const FrameHeader& b) {
    return a.version == b.version && a.layer == b.layer && a.sampleRate == b.sampleRate;
}

// Frame count (and stream byte count, 0 if absent) from a Xing/Info or VBRI header.
struct VbrInfo {
    uint32_t frames = 0;
    uint32_t bytes = 0;
};

std::optional<VbrInfo> readVbrHeader(const uint8_t* frame, size_t avail, const FrameHeader& h) {
    // Xing/Info sits right after the side info. Some encoders ignore the CRC
    // when placing it, so try both offsets.
    int sideInfo = (h.version == 1) ? (h.mono ? 17 : 32) : (h.mono ? 9 : 17);
    for (int crc : {h.hasCrc ? 2 : 0, 0}) {
        size_t off = 4 + static_cast<size_t>(crc) + static_cast<size_t>(sideInfo);
        if (off + 8 > avail) continue;
        const uint8_t* x = frame + off;
        if (std::memcmp(x, "Xing", 4) != 0 && std::memcmp(x, "Info", 4) != 0) continue;
        uint32_t flags = readBE32(x + 4);
        size_t pos = off + 8;
        VbrInfo info;
        if (flags & 0x1) {
            if (pos + 4 > avail) return std::nullopt;
            info.frames = readBE32(frame + pos);
            pos += 4;
        }
        if (flags & 0x2) {
            if (pos + 4 > avail) return std::nullopt;
            info.bytes = readBE32(frame + pos);
        }
        if (info.frames == 0) return std::nullopt;  // header without a frame count
        return info;
    }
    // Fraunhofer VBRI: fixed 32 bytes after the 4-byte header.
    constexpr size_t vbriOff = 36;
    if (vbriOff + 18 <= avail && std::memcmp(frame + vbriOff, "VBRI", 4) == 0) {
        VbrInfo info;
        info.bytes = readBE32(frame + vbriOff + 10);
        info.frames = readBE32(frame + vbriOff + 14);
        if (info.frames > 0) return info;
    }
    return std::nullopt;
}

} // namespace

const std::vector<std::string>& mimeTypes() {
    static const std::vector<std::string> kTypes = {
        "audio/mpeg", "audio/mp3", "audio/x-mpeg", "audio/mpeg3"};
    return kTypes;
}

bool isMp3MimeType(std::string_view mimeType) {
    std::string lower(mimeType);
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    const auto& types = mimeTypes();
    return std::find(types.begin(), types.end(), lower) != types.end();
}

std::optional<FrameHeader> parseFrameHeader(const uint8_t* p) {
    if (p[0] != 0xFF || (p[1] & 0xE0) != 0xE0) return std::nullopt;

    int versionBits = (p[1] >> 3) & 0x03;   // 00=2.5, 01=reserved, 10=2, 11=1
    int layerBits = (p[1] >> 1) & 0x03;     // 01=III, 10=II, 11=I, 00=reserved
    int bitrateIdx = (p[2] >> 4) & 0x0F;
    int srIdx = (p[2] >> 2) & 0x03;
    if (versionBits == 1 || layerBits == 0 || bitrateIdx == 0 || bitrateIdx == 15 || srIdx == 3) {
        return std::nullopt;
    }

    FrameHeader h;
    h.version = versionBits == 3 ? 1 : (versionBits == 2 ? 2 : 25);
    h.layer = 4 - layerBits;
    h.hasCrc = (p[1] & 0x01) == 0;
    h.mono = ((p[3] >> 6) & 0x03) == 3;
    int padding = (p[2] >> 1) & 0x01;

    int vIdx = h.version == 1 ? 0 : 1;
    h.bitrateKbps = kBitrates[vIdx][h.layer - 1][bitrateIdx];
    h.sampleRate = kSampleRates[h.version == 1 ? 0 : (h.version == 2 ? 1 : 2)][srIdx];

    long bps = static_cast<long>(h.bitrateKbps) * 1000;
    if (h.layer == 1) {
        h.samplesPerFrame = 384;
        h.frameBytes = static_cast<int>((12 * bps / h.sampleRate + padding) * 4);
    } else if (h.layer == 2 || h.version == 1) {
        h.samplesPerFrame = 1152;
        h.frameBytes = static_cast<int>(144 * bps / h.sampleRate + padding);
    } else {  // Layer III, MPEG2/2.5
        h.samplesPerFrame = 576;
        h.frameBytes = static_cast<int>(72 * bps / h.sampleRate + padding);
    }
    if (h.frameBytes < 4) return std::nullopt;
    return h;
}

std::optional<Estimate> estimateDuration(const uint8_t* data, size_t len, int64_t audioBytes) {
    if (!data || len < 4 || audioBytes <= 0) return std::nullopt;

    for (size_t i = 0; i + 4 <= len; ++i) {
        auto h = parseFrameHeader(data + i);
        if (!h) continue;

        // Guard against a false sync inside junk: when the next frame start is in
        // the buffer, it must be a header for the same stream.
        size_t next = i + static_cast<size_t>(h->frameBytes);
        if (next + 4 <= len) {
            auto h2 = parseFrameHeader(data + next);
            if (!h2 || !sameStream(*h, *h2)) continue;
        }

        int64_t streamBytes = audioBytes - static_cast<int64_t>(i);
        if (streamBytes <= 0) return std::nullopt;

        Estimate est;
        if (auto vbr = readVbrHeader(data + i, len - i, *h)) {
            est.durationSeconds =
                static_cast<double>(vbr->frames) * h->samplesPerFrame / h->sampleRate;
            double bytes = vbr->bytes > 0 ? static_cast<double>(vbr->bytes)
                                          : static_cast<double>(streamBytes);
            if (est.durationSeconds > 0.0) {
                // A crafted header (one frame, 4 GiB) would overflow int: work in
                // double and clamp before narrowing.
                const double kbps = bytes * 8.0 / est.durationSeconds / 1000.0;
                est.bitrateKbps = static_cast<int>(
                    std::lround(std::clamp(kbps, 0.0, static_cast<double>(kMaxBitrateKbps))));
            }
        } else {
            est.bitrateKbps = h->bitrateKbps;
            est.durationSeconds =
                static_cast<double>(streamBytes) * 8.0 / (static_cast<double>(h->bitrateKbps) * 1000.0);
        }
        if (est.durationSeconds <= 0.0) return std::nullopt;
        return est;
    }
    return std::nullopt;
}

} // namespace forge::mp3
