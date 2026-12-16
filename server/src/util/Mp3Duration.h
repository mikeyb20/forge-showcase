#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace forge::mp3 {

/// Decoded fields of one MPEG audio frame header (MPEG 1/2/2.5, Layer I/II/III).
struct FrameHeader {
    int version = 0;          // 1 = MPEG1, 2 = MPEG2, 25 = MPEG2.5
    int layer = 0;            // 1, 2 or 3
    int bitrateKbps = 0;
    int sampleRate = 0;       // Hz
    int samplesPerFrame = 0;
    int frameBytes = 0;       // whole frame including the 4-byte header
    bool hasCrc = false;
    bool mono = false;
};

/// Parse the 4 bytes at `p` as an MPEG audio frame header. Returns nullopt for
/// anything that is not a valid header (bad sync, reserved fields, free-format
/// bitrate).
std::optional<FrameHeader> parseFrameHeader(const uint8_t* p);

/// MIME types clients and older uploads use for MP3 audio ("audio/mpeg" plus the
/// common aliases), lowercase. The one list both the upload path and the duration
/// backfill query use.
const std::vector<std::string>& mimeTypes();

/// True when `mimeType` (case-insensitive) is one of mimeTypes().
bool isMp3MimeType(std::string_view mimeType);

/// Ceiling for a derived average bitrate. Real MP3 streams top out at 448 kbps
/// (free-format Layer III at 640); anything above comes from a bogus VBR header.
inline constexpr int kMaxBitrateKbps = 640;

struct Estimate {
    double durationSeconds = 0.0;
    int bitrateKbps = 0;      // average bitrate (exact for CBR, derived for VBR)
};

/// Estimate the playing time of an MP3 stream.
///
/// `data`/`len` is the start of the audio stream (the bytes right after any ID3v2
/// tag; 64 KB is plenty). `audioBytes` is the size of the audio stream from that
/// point to the end of the file, excluding any trailing ID3v1 tag.
///
/// Uses the Xing/Info or VBRI header in the first frame when present (frame count
/// x samples per frame / sample rate — exact for VBR and for LAME/ffmpeg files
/// whose Info frame is written at a different bitrate than the audio), and falls
/// back to the constant-bitrate formula from the first frame otherwise.
std::optional<Estimate> estimateDuration(const uint8_t* data, size_t len, int64_t audioBytes);

} // namespace forge::mp3
