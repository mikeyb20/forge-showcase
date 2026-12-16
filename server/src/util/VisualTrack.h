#pragma once

// Visual track: a low-rate log-band spectrum of an audio file, precomputed so the
// phone app can animate a visualizer without sampling live audio.
//
// Pure math + the on-disk cache format. No process spawning, no I/O beyond
// the encode/decode helpers working on in-memory buffers.
//
// Pipeline (all mono PCM at kSampleRate):
//   frame f is centred at sample f*kHop; the kFftSize window spans
//   [f*kHop - kFftSize/2, f*kHop + kFftSize/2) with zero padding outside the
//   signal. Hann window → radix-2 FFT → magnitude → per band the max bin
//   magnitude → dBFS (full-scale sine ≈ 0 dBFS). frame_count = ceil(N / kHop).
//   normalize() then maps [trackPeakDb - kRangeDb, trackPeakDb] → [0, 255].
//
// Cache file (<storage>/visual/<file_id>.v1.bin), all integers little-endian:
//   offset 0  : 4 bytes magic "FVT1"
//   offset 4  : uint16 fps          (kFps)
//   offset 6  : uint16 bands        (kBands)
//   offset 8  : uint32 frame_count
//   offset 12 : uint32 duration in milliseconds
//   offset 16 : frame_count * bands bytes, frame-major (byte f*bands+b = band b at f/fps s)

#include <complex>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace forge::visual {

inline constexpr int kVersion = 1;
inline constexpr int kFps = 20;
inline constexpr int kBands = 16;
inline constexpr int kSampleRate = 24000;
inline constexpr int kHop = kSampleRate / kFps;          // 1200
inline constexpr int kFftSize = 2048;
inline constexpr int kMaxSeconds = 7200;                  // 2 hours
inline constexpr size_t kMaxFrames = static_cast<size_t>(kFps) * kMaxSeconds;
inline constexpr float kMinHz = 40.0f;
inline constexpr float kMaxHz = 12000.0f;
inline constexpr float kRangeDb = 60.0f;
// Band values at or below this are treated as silence (byte 0), and a track
// whose peak is at or below it normalises to all zeros.
inline constexpr float kSilenceDb = -100.0f;
inline constexpr size_t kHeaderSize = 16;

// In-place iterative radix-2 complex FFT. a.size() must be a power of two.
void fft(std::vector<std::complex<float>>& a);

// Inclusive FFT-bin range [lo, hi] for each band (always at least one bin).
struct BandRange { int lo; int hi; };
const std::vector<BandRange>& bandRanges();

// Streaming analyser: push PCM in any chunk size, then finish(). Keeps only a
// window's worth of samples plus 16 floats per frame — never the whole PCM.
class Analyzer {
public:
    // `maxFrames` caps the output (clamped to kMaxFrames, the 2-hour default);
    // tests pass a small cap to exercise the cap logic cheaply.
    explicit Analyzer(size_t maxFrames = kMaxFrames);

    // Feed samples. Returns false once maxFrames() frames exist (further input ignored).
    bool push(const int16_t* samples, size_t count);
    // Emit the trailing frames (zero-padded). Call once after the last push.
    void finish();

    bool capped() const { return capped_; }
    size_t maxFrames() const { return maxFrames_; }
    size_t frameCount() const { return bandDb_.size() / kBands; }
    // Samples consumed (excludes anything ignored after the cap).
    uint64_t sampleCount() const { return totalSamples_; }
    double durationSeconds() const { return static_cast<double>(totalSamples_) / kSampleRate; }
    // Frame-major band levels in dBFS (frameCount() * kBands floats).
    const std::vector<float>& bandDb() const { return bandDb_; }

private:
    void computeFrame(const float* window);

    size_t maxFrames_;
    std::vector<float> buf_;        // samples starting at absolute index bufStart_
    int64_t bufStart_;
    uint64_t totalSamples_ = 0;
    size_t nextFrame_ = 0;
    bool capped_ = false;
    bool finished_ = false;
    std::vector<float> hann_;
    std::vector<std::complex<float>> scratch_;
    std::vector<float> bandDb_;
};

// Map dBFS band values to bytes: [peak - rangeDb, peak] → [0, 255], clamped.
// Values <= kSilenceDb → 0; an all-silent track → all zeros.
std::vector<uint8_t> normalize(const std::vector<float>& bandDb, float rangeDb = kRangeDb);

struct Track {
    uint32_t frameCount = 0;
    double durationSeconds = 0.0;
    std::vector<uint8_t> frames;   // frameCount * kBands bytes
};

// Convenience for tests: analyse a whole in-memory buffer and normalise.
Track analyze(const int16_t* samples, size_t count);

// Cache (de)serialisation. decode returns nullopt on any malformed input.
std::string encodeCache(const Track& track);
std::optional<Track> decodeCache(const std::string& bytes);

// <storagePath>/visual/<fileId>.v1.bin
std::string cachePath(const std::string& storagePath, int fileId);

} // namespace forge::visual
