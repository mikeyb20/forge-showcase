# Media Streaming Reference

## Range Request HTTP Spec

### Client Request
```
GET /api/media/42/stream HTTP/1.1
Range: bytes=0-499
```

### Server Response (206 Partial Content)
```
HTTP/1.1 206 Partial Content
Content-Type: video/mp4
Content-Length: 500
Content-Range: bytes 0-499/10000
Accept-Ranges: bytes

[500 bytes of data]
```

### Range Header Formats

| Format | Meaning |
|---|---|
| `bytes=0-499` | First 500 bytes (positions 0 through 499 inclusive) |
| `bytes=500-999` | Second 500 bytes |
| `bytes=500-` | From byte 500 to end of file |
| `bytes=-500` | Last 500 bytes |

**CRITICAL:** Ranges are **inclusive** on both ends. `bytes=0-499` means 500 bytes, not 499.

### Content-Range Header Format
```
Content-Range: bytes START-END/TOTAL
```
- `START`: first byte position (0-indexed)
- `END`: last byte position (inclusive)
- `TOTAL`: total file size in bytes
- Content-Length = END - START + 1

## Range Header Parsing

```cpp
struct ByteRange {
    int64_t start;
    int64_t end; // Inclusive
};

std::optional<ByteRange> parseRangeHeader(const std::string& header, int64_t fileSize) {
    // Expected format: "bytes=START-END" or "bytes=START-" or "bytes=-SUFFIX"
    if (header.substr(0, 6) != "bytes=") return std::nullopt;

    std::string rangeSpec = header.substr(6);
    auto dashPos = rangeSpec.find('-');
    if (dashPos == std::string::npos) return std::nullopt;

    std::string startStr = rangeSpec.substr(0, dashPos);
    std::string endStr = rangeSpec.substr(dashPos + 1);

    ByteRange range;

    if (startStr.empty()) {
        // Suffix range: bytes=-500 → last 500 bytes
        int64_t suffix = std::stoll(endStr);
        if (suffix <= 0 || suffix > fileSize) return std::nullopt;
        range.start = fileSize - suffix;
        range.end = fileSize - 1;
    } else if (endStr.empty()) {
        // Open-ended: bytes=500- → from 500 to EOF
        range.start = std::stoll(startStr);
        range.end = fileSize - 1;
    } else {
        // Explicit range: bytes=500-999
        range.start = std::stoll(startStr);
        range.end = std::stoll(endStr);
    }

    // Validate
    if (range.start < 0 || range.start >= fileSize) return std::nullopt;
    if (range.end < range.start) return std::nullopt;

    // Clamp end to file size
    if (range.end >= fileSize) range.end = fileSize - 1;

    return range;
}
```

## Stream Response Builder

```cpp
void MediaController::stream(RequestContext& ctx) {
    int fileId = std::stoi(ctx.pathParams.at("id"));

    auto file = mediaService_.getStreamableFile(ctx.userId, fileId);
    if (!file) {
        ctx.respond(HttpResponse::notFound("Media file not found"));
        return;
    }

    auto& f = file.value();
    auto rangeHeader = ctx.request.getHeader("range");

    if (rangeHeader.empty()) {
        // Full file request (some clients do this first)
        auto response = HttpResponse::file(f.filepath, f.mimeType, f.sizeBytes);
        response.headers["Accept-Ranges"] = "bytes";
        ctx.respond(std::move(response));
    } else {
        auto range = parseRangeHeader(rangeHeader, f.sizeBytes);
        if (!range) {
            HttpResponse res;
            res.statusCode = 416;
            res.statusText = "Range Not Satisfiable";
            res.headers["Content-Range"] = "bytes */" + std::to_string(f.sizeBytes);
            res.headers["Content-Length"] = "0";
            ctx.respond(std::move(res));
            return;
        }

        auto response = HttpResponse::partialContent(
            f.filepath, f.mimeType, range->start, range->end, f.sizeBytes);
        ctx.respond(std::move(response));
    }
}
```

## FileStreamSource Class

```cpp
class FileStreamSource : public StreamSource {
public:
    FileStreamSource(const std::string& path, int64_t offset, int64_t length)
        : remaining_(length)
    {
        fd_ = ::open(path.c_str(), O_RDONLY);
        if (fd_ < 0) {
            throw std::runtime_error("Failed to open file: " + path + " (" + strerror(errno) + ")");
        }

        // Seek to offset
        if (offset > 0) {
            if (::lseek(fd_, offset, SEEK_SET) == -1) {
                ::close(fd_);
                throw std::runtime_error("Failed to seek in file");
            }
        }
    }

    ~FileStreamSource() override {
        if (fd_ >= 0) ::close(fd_);
    }

    // Non-copyable, movable
    FileStreamSource(const FileStreamSource&) = delete;
    FileStreamSource& operator=(const FileStreamSource&) = delete;
    FileStreamSource(FileStreamSource&& other) noexcept
        : fd_(other.fd_), remaining_(other.remaining_) {
        other.fd_ = -1;
    }

    size_t read(char* buffer, size_t maxBytes) override {
        if (remaining_ <= 0) return 0;

        // Cap read at 64KB and remaining bytes
        size_t toRead = std::min({
            maxBytes,
            static_cast<size_t>(65536),
            static_cast<size_t>(remaining_)
        });

        ssize_t bytesRead = ::read(fd_, buffer, toRead);
        if (bytesRead <= 0) return 0;

        remaining_ -= bytesRead;
        return static_cast<size_t>(bytesRead);
    }

    int64_t remaining() const override { return remaining_; }
    bool hasMore() const override { return remaining_ > 0; }

private:
    int fd_ = -1;
    int64_t remaining_;
};
```

## Audio Metadata Extraction (ID3v2)

### ID3v2 Tag Structure

```
Bytes   Content
0-2     "ID3"  (magic bytes)
3       Major version (3 = ID3v2.3, 4 = ID3v2.4)
4       Revision
5       Flags (bit 7: unsync, bit 6: extended header, bit 5: experimental)
6-9     Tag size (28-bit syncsafe integer, big-endian)

[Extended header if flag set]

[Frames]:
  0-3   Frame ID (4 ASCII chars: TIT2, TPE1, TALB, APIC, etc.)
  4-7   Frame size (32-bit big-endian in v2.3, syncsafe in v2.4)
  8-9   Frame flags
  10+   Frame data
```

### Key Frames

| Frame ID | Name | Content |
|---|---|---|
| TIT2 | Title | Text string |
| TPE1 | Artist | Text string |
| TALB | Album | Text string |
| TRCK | Track number | "3" or "3/12" |
| TYER/TDRC | Year | "2024" |
| TCON | Genre | Text or numeric |
| APIC | Attached picture | Image binary (album art) |
| TLEN | Duration | Milliseconds as text |

### Metadata Extraction Implementation

```cpp
struct MediaMetadata {
    std::string title;
    std::string artist;
    std::string album;
    int trackNumber = 0;
    int year = 0;
    std::string genre;
    double durationSeconds = 0.0;
    std::string codec;
    int bitrate = 0;
    bool hasCoverArt = false;
    std::string coverArtMimeType;
    std::vector<uint8_t> coverArtData;
};

Result<MediaMetadata> MediaService::extractMetadata(const std::string& filePath,
                                                      const std::string& mimeType) {
    MediaMetadata meta;

    if (mimeType == "audio/mpeg") {
        return extractId3(filePath);
    } else if (mimeType == "audio/flac") {
        return extractVorbisComment(filePath);
    } else if (mimeType == "audio/ogg") {
        return extractVorbisComment(filePath);
    } else if (mimeType == "video/mp4") {
        return extractMp4Metadata(filePath);
    }

    return Result<MediaMetadata>::ok(meta); // Unknown format, return empty
}

Result<MediaMetadata> MediaService::extractId3(const std::string& filePath) {
    MediaMetadata meta;

    int fd = ::open(filePath.c_str(), O_RDONLY);
    if (fd < 0) return Result<MediaMetadata>::err("Cannot open file");

    // Read ID3v2 header (10 bytes)
    uint8_t header[10];
    if (::read(fd, header, 10) != 10) {
        ::close(fd);
        return Result<MediaMetadata>::ok(meta); // No ID3 tag
    }

    // Check magic bytes
    if (header[0] != 'I' || header[1] != 'D' || header[2] != '3') {
        ::close(fd);
        return Result<MediaMetadata>::ok(meta); // No ID3v2 tag
    }

    int version = header[3]; // 3 or 4
    // Syncsafe size: each byte uses only 7 bits
    uint32_t tagSize = (header[6] << 21) | (header[7] << 14) | (header[8] << 7) | header[9];

    // Read all tag data
    std::vector<uint8_t> tagData(tagSize);
    ::read(fd, tagData.data(), tagSize);
    ::close(fd);

    // Parse frames
    size_t pos = 0;
    while (pos + 10 <= tagSize) {
        std::string frameId(reinterpret_cast<char*>(&tagData[pos]), 4);
        if (frameId[0] == '\0') break; // Padding

        uint32_t frameSize;
        if (version == 4) {
            // Syncsafe size in v2.4
            frameSize = (tagData[pos+4] << 21) | (tagData[pos+5] << 14)
                      | (tagData[pos+6] << 7) | tagData[pos+7];
        } else {
            // Regular big-endian in v2.3
            frameSize = (tagData[pos+4] << 24) | (tagData[pos+5] << 16)
                      | (tagData[pos+6] << 8) | tagData[pos+7];
        }

        pos += 10; // Skip frame header

        if (pos + frameSize > tagSize) break;

        if (frameId == "TIT2") {
            meta.title = parseTextFrame(tagData.data() + pos, frameSize);
        } else if (frameId == "TPE1") {
            meta.artist = parseTextFrame(tagData.data() + pos, frameSize);
        } else if (frameId == "TALB") {
            meta.album = parseTextFrame(tagData.data() + pos, frameSize);
        } else if (frameId == "TRCK") {
            auto trackStr = parseTextFrame(tagData.data() + pos, frameSize);
            meta.trackNumber = std::atoi(trackStr.c_str());
        } else if (frameId == "APIC") {
            parseApicFrame(tagData.data() + pos, frameSize, meta);
        }

        pos += frameSize;
    }

    // Estimate duration from file size and bitrate (rough)
    // For accurate duration, parse audio frames or use a library

    return Result<MediaMetadata>::ok(meta);
}

std::string parseTextFrame(const uint8_t* data, size_t size) {
    if (size == 0) return "";
    uint8_t encoding = data[0]; // 0=Latin1, 1=UTF-16, 2=UTF-16BE, 3=UTF-8
    if (encoding == 0 || encoding == 3) {
        // Latin-1 or UTF-8
        return std::string(reinterpret_cast<const char*>(data + 1), size - 1);
    }
    // UTF-16: simplified handling (skip BOM, convert)
    // In production, use proper UTF-16 → UTF-8 conversion
    return "";
}

void parseApicFrame(const uint8_t* data, size_t size, MediaMetadata& meta) {
    uint8_t encoding = data[0];
    size_t pos = 1;

    // MIME type (null-terminated)
    std::string mimeType;
    while (pos < size && data[pos] != '\0') {
        mimeType += static_cast<char>(data[pos++]);
    }
    pos++; // Skip null

    // Picture type (1 byte): 0=Other, 3=Front cover
    pos++; // Skip picture type

    // Description (null-terminated)
    while (pos < size && data[pos] != '\0') pos++;
    pos++; // Skip null

    // Rest is image data
    if (pos < size) {
        meta.hasCoverArt = true;
        meta.coverArtMimeType = mimeType;
        meta.coverArtData.assign(data + pos, data + size);
    }
}
```

### Store Metadata in Database

```cpp
void MediaService::storeMetadata(int fileId, const MediaMetadata& meta) {
    // Save cover art to disk if present
    std::string coverPath;
    if (meta.hasCoverArt && !meta.coverArtData.empty()) {
        coverPath = config_.storageRoot + "/thumbnails/" + std::to_string(fileId) + "_cover.jpg";
        std::ofstream out(coverPath, std::ios::binary);
        out.write(reinterpret_cast<const char*>(meta.coverArtData.data()),
                  meta.coverArtData.size());
    }

    db_.execute(
        "INSERT INTO media_metadata (file_id, title, artist, album, duration_seconds, "
        "cover_art_path, codec, bitrate) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
        "ON CONFLICT (file_id) DO UPDATE SET title=$2, artist=$3, album=$4, "
        "duration_seconds=$5, cover_art_path=$6, codec=$7, bitrate=$8",
        {std::to_string(fileId), meta.title, meta.artist, meta.album,
         std::to_string(meta.durationSeconds), coverPath,
         meta.codec, std::to_string(meta.bitrate)}
    );
}
```

## Playlist Management

### Database Operations

```cpp
Result<Playlist> MediaService::createPlaylist(int userId, const std::string& name) {
    auto row = db_.queryOne(
        "INSERT INTO playlists (owner_id, name, is_shared) VALUES ($1, $2, false) RETURNING *",
        {std::to_string(userId), name}
    );
    if (!row) return Result<Playlist>::err("Failed to create playlist");
    return Result<Playlist>::ok(Playlist::fromRow(*row));
}

Result<void> MediaService::addTrack(int playlistId, int fileId, int userId) {
    // Verify ownership
    auto playlist = db_.queryOne(
        "SELECT owner_id FROM playlists WHERE id = $1", {std::to_string(playlistId)}
    );
    if (!playlist || playlist->getInt("owner_id") != userId) {
        return Result<void>::err("Not your playlist");
    }

    // Get next position
    auto maxPos = db_.queryScalar<int>(
        "SELECT COALESCE(MAX(position), 0) FROM playlist_tracks WHERE playlist_id = $1",
        {std::to_string(playlistId)}
    );

    db_.execute(
        "INSERT INTO playlist_tracks (playlist_id, file_id, position) VALUES ($1, $2, $3)",
        {std::to_string(playlistId), std::to_string(fileId),
         std::to_string(maxPos.value_or(0) + 1)}
    );

    return Result<void>::ok();
}

// Reorder tracks
Result<void> MediaService::reorderTracks(int playlistId, const std::vector<int>& trackIds, int userId) {
    auto playlist = db_.queryOne(
        "SELECT owner_id FROM playlists WHERE id = $1", {std::to_string(playlistId)}
    );
    if (!playlist || playlist->getInt("owner_id") != userId) {
        return Result<void>::err("Not your playlist");
    }

    db_.transaction([&](Database& tx) {
        for (size_t i = 0; i < trackIds.size(); ++i) {
            tx.execute(
                "UPDATE playlist_tracks SET position = $1 WHERE id = $2 AND playlist_id = $3",
                {std::to_string(i + 1), std::to_string(trackIds[i]), std::to_string(playlistId)}
            );
        }
    });

    return Result<void>::ok();
}

// Get playlist with tracks and metadata
Result<PlaylistWithTracks> MediaService::getPlaylistWithTracks(int playlistId, int userId) {
    auto playlist = db_.queryOne(
        "SELECT * FROM playlists WHERE id = $1 AND (owner_id = $2 OR is_shared = true)",
        {std::to_string(playlistId), std::to_string(userId)}
    );
    if (!playlist) return Result<PlaylistWithTracks>::err("Playlist not found");

    auto tracks = db_.query(
        "SELECT pt.id, pt.position, f.id as file_id, f.filename, f.mime_type, f.size_bytes, "
        "mm.title, mm.artist, mm.album, mm.duration_seconds, mm.cover_art_path "
        "FROM playlist_tracks pt "
        "JOIN files f ON pt.file_id = f.id "
        "LEFT JOIN media_metadata mm ON f.id = mm.file_id "
        "WHERE pt.playlist_id = $1 "
        "ORDER BY pt.position",
        {std::to_string(playlistId)}
    );

    PlaylistWithTracks result;
    result.playlist = Playlist::fromRow(*playlist);
    for (auto& row : tracks) {
        result.tracks.push_back(PlaylistTrack::fromRow(row));
    }

    return Result<PlaylistWithTracks>::ok(result);
}
```

## Frontend Media Player Integration

### Types (frontend/src/types/media.ts)

```typescript
interface MediaMetadataResponse {
  file_id: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_seconds: number | null;
  cover_art_url: string | null;
  codec: string | null;
  bitrate: number | null;
}

interface Track {
  fileId: number;
  filename: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSeconds: number | null;
  coverArtUrl: string | null;
  streamUrl: string;
}
```

### Media API (frontend/src/api/media.ts)

```typescript
// Stream URL includes JWT as query param (required for <audio> src)
const streamUrl = `/api/v1/media/${fileId}/stream?token=${accessToken}`;

// Cover art URL (also needs token)
const coverUrl = `/api/v1/media/${fileId}/cover?token=${accessToken}`;

// Metadata endpoint (uses standard Authorization header via apiClient)
const metadata = await apiClient.get(`/api/v1/media/${fileId}/metadata`);

// Check if a file is audio
function isAudioFile(file: FileRecord): boolean {
  return file.mime_type?.startsWith('audio/') ?? false;
}
```

### Player Architecture

- **`useMediaPlayer` hook** — Manages `HTMLAudioElement` in a ref, exposes play/pause/seek/volume/mute
- **`PlayerContext`** — Wraps `useMediaPlayer`, adds queue management, keyboard shortcuts, track metadata fetching
- **`PlayerProvider`** — Wraps entire app (inside `AuthProvider`), so player persists across page navigation
- **`PlayerBar`** — Fixed bottom bar with NowPlaying info, transport controls, wavesurfer.js waveform, volume slider
- **Keyboard shortcuts** — Space=toggle, Left/Right=seek ±10s, Up/Down=volume ±0.1 (skips input/textarea)
- **Volume/mute** — Persisted via `useLocalStorage` (`forge_player_volume`, `forge_player_muted`)
- **wavesurfer.js** — Waveform visualization, attaches to existing `HTMLAudioElement` via `media` option

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| Video seeking jumps to wrong position | Off-by-one in Content-Range (exclusive vs inclusive) | Content-Range ranges are **inclusive**: `bytes 0-499/1000` = 500 bytes |
| Browser video can't seek | Missing `Accept-Ranges: bytes` header | Always include `Accept-Ranges: bytes` in media responses |
| Server OOM during video streaming | Loading entire file into memory for response | Use FileStreamSource with 64KB chunks |
| Audio metadata returns empty | ID3v2.4 syncsafe integers parsed as regular integers | Check version byte and use correct size decoding |
| Cover art shows wrong image | APIC frame parsed incorrectly, wrong offset into image data | Skip encoding byte, MIME type, picture type, and description before image data |
| Playlist reorder loses tracks | Updating position without transaction | Wrap reorder in database transaction |
| Range request returns 200 instead of 206 | Not checking for Range header | Check `ctx.request.getHeader("range")` before building response |
| Content-Length wrong for partial response | Using total file size instead of range length | Content-Length = rangeEnd - rangeStart + 1 |
| Gzip applied to media files | Compression middleware doesn't check MIME type | Skip compression for audio/*, video/*, image/* (except SVG) |
| Second audio/video request fails | File descriptor leak in StreamSource | Ensure destructor closes fd; use RAII |
