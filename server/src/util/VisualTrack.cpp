#include "VisualTrack.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace forge::visual {

namespace {

constexpr double kPi = 3.14159265358979323846;

// Twiddle factors e^{-2πik/n} for k in [0, n/2).
std::vector<std::complex<float>> makeTwiddles(size_t n) {
    std::vector<std::complex<float>> tw(n / 2);
    for (size_t k = 0; k < n / 2; ++k) {
        double ang = -2.0 * kPi * static_cast<double>(k) / static_cast<double>(n);
        tw[k] = {static_cast<float>(std::cos(ang)), static_cast<float>(std::sin(ang))};
    }
    return tw;
}

void fftWithTwiddles(std::vector<std::complex<float>>& a,
                     const std::vector<std::complex<float>>& tw) {
    const size_t n = a.size();
    if (n < 2) return;
    // Bit-reversal permutation.
    for (size_t i = 1, j = 0; i < n; ++i) {
        size_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap(a[i], a[j]);
    }
    // Butterflies.
    for (size_t len = 2; len <= n; len <<= 1) {
        const size_t half = len / 2;
        const size_t step = n / len;
        for (size_t i = 0; i < n; i += len) {
            for (size_t k = 0; k < half; ++k) {
                std::complex<float> t = a[i + k + half] * tw[k * step];
                std::complex<float> u = a[i + k];
                a[i + k] = u + t;
                a[i + k + half] = u - t;
            }
        }
    }
}

const std::vector<std::complex<float>>& fftTwiddles() {
    static const auto tw = makeTwiddles(kFftSize);
    return tw;
}

// Magnitude of a full-scale (amplitude 1.0) on-bin sine under a periodic Hann
// window: amplitude * sum(window) / 2 = 1 * (N/2) / 2.
constexpr float kFullScaleMag = static_cast<float>(kFftSize) / 4.0f;

void putLe16(std::string& out, uint16_t v) {
    out.push_back(static_cast<char>(v & 0xFF));
    out.push_back(static_cast<char>((v >> 8) & 0xFF));
}
void putLe32(std::string& out, uint32_t v) {
    for (int i = 0; i < 4; ++i) out.push_back(static_cast<char>((v >> (8 * i)) & 0xFF));
}
uint32_t getLe(const std::string& s, size_t off, int bytes) {
    uint32_t v = 0;
    for (int i = 0; i < bytes; ++i) {
        v |= static_cast<uint32_t>(static_cast<unsigned char>(s[off + static_cast<size_t>(i)]))
             << (8 * i);
    }
    return v;
}

} // namespace

void fft(std::vector<std::complex<float>>& a) {
    if (a.size() == static_cast<size_t>(kFftSize)) {
        fftWithTwiddles(a, fftTwiddles());
    } else {
        fftWithTwiddles(a, makeTwiddles(a.size()));
    }
}

const std::vector<BandRange>& bandRanges() {
    static const std::vector<BandRange> ranges = [] {
        std::vector<BandRange> r;
        const double binHz = static_cast<double>(kSampleRate) / kFftSize;
        const double minHz = static_cast<double>(kMinHz);
        const double ratio = static_cast<double>(kMaxHz) / minHz;
        const int maxBin = kFftSize / 2;
        for (int b = 0; b < kBands; ++b) {
            double lowHz = minHz * std::pow(ratio, static_cast<double>(b) / kBands);
            double highHz = minHz * std::pow(ratio, static_cast<double>(b + 1) / kBands);
            int lo = static_cast<int>(std::ceil(lowHz / binHz));
            int hi = static_cast<int>(std::ceil(highHz / binHz)) - 1;  // bins strictly below highHz
            if (b == kBands - 1) hi = static_cast<int>(std::floor(highHz / binHz));
            hi = std::min(hi, maxBin);
            if (hi < lo) {
                int c = static_cast<int>(std::lround(std::sqrt(lowHz * highHz) / binHz));
                c = std::clamp(c, 1, maxBin);
                lo = hi = c;
            }
            r.push_back({lo, hi});
        }
        return r;
    }();
    return ranges;
}

// ─── Analyzer ────────────────────────────────────────────────

Analyzer::Analyzer(size_t maxFrames)
    : maxFrames_(std::min(maxFrames, kMaxFrames)),
      buf_(static_cast<size_t>(kFftSize / 2), 0.0f),
      bufStart_(-static_cast<int64_t>(kFftSize / 2)),
      hann_(static_cast<size_t>(kFftSize)),
      scratch_(static_cast<size_t>(kFftSize)) {
    for (size_t n = 0; n < hann_.size(); ++n) {
        hann_[n] = static_cast<float>(
            0.5 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(n) / kFftSize));
    }
}

void Analyzer::computeFrame(const float* window) {
    for (size_t i = 0; i < static_cast<size_t>(kFftSize); ++i) {
        scratch_[i] = {window[i] * hann_[i], 0.0f};
    }
    fftWithTwiddles(scratch_, fftTwiddles());
    for (const auto& range : bandRanges()) {
        float maxMag = 0.0f;
        for (int k = range.lo; k <= range.hi; ++k) {
            maxMag = std::max(maxMag, std::abs(scratch_[static_cast<size_t>(k)]));
        }
        float rel = std::max(maxMag / kFullScaleMag, 1e-10f);
        bandDb_.push_back(20.0f * std::log10(rel));
    }
    ++nextFrame_;
}

bool Analyzer::push(const int16_t* samples, size_t count) {
    if (capped_ || finished_) return false;
    const uint64_t limit = static_cast<uint64_t>(maxFrames_) * kHop;
    uint64_t room = limit - totalSamples_;
    size_t take = count;
    if (static_cast<uint64_t>(take) >= room) {
        take = static_cast<size_t>(room);
        capped_ = true;
    }
    buf_.reserve(buf_.size() + take);
    for (size_t i = 0; i < take; ++i) buf_.push_back(static_cast<float>(samples[i]) / 32768.0f);
    totalSamples_ += take;

    const int64_t half = kFftSize / 2;
    const int64_t bufEnd = bufStart_ + static_cast<int64_t>(buf_.size());
    while (nextFrame_ < maxFrames_) {
        int64_t centre = static_cast<int64_t>(nextFrame_) * kHop;
        if (centre + half > bufEnd) break;
        computeFrame(buf_.data() + (centre - half - bufStart_));
    }
    // Drop samples no future frame needs.
    int64_t keepFrom = static_cast<int64_t>(nextFrame_) * kHop - half;
    if (keepFrom > bufStart_) {
        size_t drop = static_cast<size_t>(std::min<int64_t>(keepFrom - bufStart_,
                                                            static_cast<int64_t>(buf_.size())));
        buf_.erase(buf_.begin(), buf_.begin() + static_cast<std::ptrdiff_t>(drop));
        bufStart_ += static_cast<int64_t>(drop);
    }
    return !capped_;
}

void Analyzer::finish() {
    if (finished_) return;
    finished_ = true;
    const int64_t half = kFftSize / 2;
    while (nextFrame_ < maxFrames_ &&
           static_cast<uint64_t>(nextFrame_) * kHop < totalSamples_) {
        int64_t centre = static_cast<int64_t>(nextFrame_) * kHop;
        int64_t need = centre + half - bufStart_;
        if (static_cast<int64_t>(buf_.size()) < need) buf_.resize(static_cast<size_t>(need), 0.0f);
        computeFrame(buf_.data() + (centre - half - bufStart_));
    }
    buf_.clear();
    buf_.shrink_to_fit();
}

// ─── Normalisation ───────────────────────────────────────────

std::vector<uint8_t> normalize(const std::vector<float>& bandDb, float rangeDb) {
    std::vector<uint8_t> out(bandDb.size(), 0);
    if (bandDb.empty() || rangeDb <= 0.0f) return out;
    float peak = *std::max_element(bandDb.begin(), bandDb.end());
    if (peak <= kSilenceDb) return out;
    const float floorDb = peak - rangeDb;
    for (size_t i = 0; i < bandDb.size(); ++i) {
        float db = bandDb[i];
        if (db <= kSilenceDb) continue;
        float v = (db - floorDb) / rangeDb * 255.0f;
        out[i] = static_cast<uint8_t>(std::lround(std::clamp(v, 0.0f, 255.0f)));
    }
    return out;
}

Track analyze(const int16_t* samples, size_t count) {
    Analyzer a;
    a.push(samples, count);
    a.finish();
    Track t;
    t.frameCount = static_cast<uint32_t>(a.frameCount());
    t.durationSeconds = a.durationSeconds();
    t.frames = normalize(a.bandDb());
    return t;
}

// ─── Cache format ────────────────────────────────────────────

std::string encodeCache(const Track& track) {
    std::string out;
    out.reserve(kHeaderSize + track.frames.size());
    out.append("FVT1", 4);
    putLe16(out, static_cast<uint16_t>(kFps));
    putLe16(out, static_cast<uint16_t>(kBands));
    putLe32(out, track.frameCount);
    double ms = std::max(0.0, track.durationSeconds * 1000.0);
    putLe32(out, static_cast<uint32_t>(std::llround(ms)));
    out.append(reinterpret_cast<const char*>(track.frames.data()), track.frames.size());
    return out;
}

std::optional<Track> decodeCache(const std::string& bytes) {
    if (bytes.size() < kHeaderSize) return std::nullopt;
    if (std::memcmp(bytes.data(), "FVT1", 4) != 0) return std::nullopt;
    if (getLe(bytes, 4, 2) != static_cast<uint32_t>(kFps)) return std::nullopt;
    if (getLe(bytes, 6, 2) != static_cast<uint32_t>(kBands)) return std::nullopt;
    uint32_t frameCount = getLe(bytes, 8, 4);
    if (frameCount > kMaxFrames) return std::nullopt;
    if (bytes.size() != kHeaderSize + static_cast<size_t>(frameCount) * kBands) return std::nullopt;
    Track t;
    t.frameCount = frameCount;
    t.durationSeconds = static_cast<double>(getLe(bytes, 12, 4)) / 1000.0;
    t.frames.assign(bytes.begin() + static_cast<std::ptrdiff_t>(kHeaderSize), bytes.end());
    return t;
}

std::string cachePath(const std::string& storagePath, int fileId) {
    return storagePath + "/visual/" + std::to_string(fileId) + ".v" +
           std::to_string(kVersion) + ".bin";
}

} // namespace forge::visual
