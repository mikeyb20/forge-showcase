# Library Evaluation

> **Status (2026-04-18):** All decisions in this document were followed in the shipped implementation. Current dependency set:
> - **C++:** nlohmann/json, libsodium (argon2id + HMAC), libpq (PostgreSQL), libcurl (GitHub + RSS + weather), zlib (gzip), stb_image (PNG/JPEG decode), Catch2 v3 (tests).
> - **Frontend:** React 19, React Router, Vite, Tailwind 4, wavesurfer.js v7, @dnd-kit (drag-and-drop), react-markdown + rehype-sanitize, date-fns, zod (not yet adopted).
> - **No hand-rolled libs:** JSON, TLS, argon2, gzip, PNG/JPEG decode all use established libraries. Hand-built: HTTP parser, router, WebSocket framing, JWT signing, rate limiter (token bucket), connection pool, migrations runner, config parser.

## Decision Framework

For each dependency, the question is: **build it, use a library, or use a system tool?**

Factors:

- **Educational value** — does building it teach you something important?
- **Complexity** — how hard is a correct implementation?
- **Security risk** — is a bug in this component a security vulnerability?
- **Maintenance burden** — will a library cause more pain than it saves?

---

## C++ Server Dependencies

### JSON Parsing/Serialization

**Decision: Use nlohmann/json**

| Option | Pros | Cons |
|---|---|---|
| nlohmann/json | Header-only, intuitive API, de facto standard, excellent docs | Slower than alternatives for large payloads |
| RapidJSON | Fastest, SAX + DOM, battle-tested | Verbose API, manual memory management |
| Build your own | Educational | Massive time sink for full spec compliance |

nlohmann/json wins. The API is natural (`json j; j["key"] = "value";`), it's header-only (trivial CMake integration via FetchContent), and performance is irrelevant at your scale.

**Integration:** Already in the bootstrap CMakeLists.txt via FetchContent.

> **See also:** [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) for the CMakeLists.txt FetchContent setup that pulls in nlohmann/json.

---

### HTTP Parsing

> **See also:** [archive/learning_roadmap.md](archive/learning_roadmap.md) Phase 2 for HTTP study prerequisites, and [overview.md](overview.md) HTTP Parser component description.

**Decision: Build your own**

The entire point of this project is parsing HTTP from raw bytes. Using a library defeats the purpose. The edge cases (partial reads, chunked Transfer-Encoding, multipart form boundaries) are where the learning happens.

Build incrementally. Start with request line + headers + Content-Length body. Add chunked encoding in Phase 7. Add multipart parsing in Phase 7. Each addition is a few hundred lines.

---

### WebSocket Framing

> **See also:** [websocket_protocol.md](websocket_protocol.md) for the full protocol spec, and [archive/learning_roadmap.md](archive/learning_roadmap.md) Phase 9 for WebSocket study prerequisites.

**Decision: Build your own**

Same reasoning as HTTP parsing. WebSocket frame parsing is compact (~200 lines for the core framing logic) and highly educational. The masking, fragmentation, and opcode handling teach you binary protocol design.

**Reference:** RFC 6455 — the framing section is only a few pages. Implement directly from the RFC.

---

### PostgreSQL Client

> **See also:** [archive/learning_roadmap.md](archive/learning_roadmap.md) Phase 4 for database study prerequisites, and [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) for PostgreSQL setup and initial schema.

**Decision: Use libpq**

| Option | Pros | Cons |
|---|---|---|
| libpq | Official C client, always up to date, universal | C API (verbose), manual PGresult management |
| libpqxx | C++ wrapper, RAII, exceptions | Another dependency layer, can lag behind features |

libpq is the right choice. Wrapping it in a C++ `Database` class with RAII (automatic PQclear on result destruction) takes about 100 lines and gives you a clean interface. libpqxx doesn't save enough time to justify another dependency.

**Integration:** System package `libpq-dev`, found via pkg-config.

---

### Password Hashing

> **See also:** [archive/architectural_concerns.md](archive/architectural_concerns.md) for password storage security requirements and Argon2id parameter recommendations.

**Decision: Use libsodium (for Argon2id)**

| Option | Pros | Cons |
|---|---|---|
| libsodium | Argon2id (current best practice), misuse-resistant API | Larger library than needed |
| bcrypt | Simple, well-understood, still secure | Older algorithm, not memory-hard |
| Build your own | — | **Never.** Crypto primitives must come from vetted libraries. |

libsodium provides `crypto_pwhash()` implementing Argon2id — the OWASP-recommended password hashing algorithm. The API is designed to be hard to misuse.

**Integration:** System package `libsodium-dev`, found via pkg-config.

```cpp
// Hash
crypto_pwhash_str(hash, password, strlen(password),
    crypto_pwhash_OPSLIMIT_MODERATE, crypto_pwhash_MEMLIMIT_MODERATE);

// Verify
crypto_pwhash_str_verify(hash, password, strlen(password));
```

---

### JWT (JSON Web Tokens)

**Decision: Build your own (HMAC-SHA256 only)**

| Option | Pros | Cons |
|---|---|---|
| Build your own (HS256) | Simple (~100 lines), educational, no dependency | Must get base64url and HMAC right |
| jwt-cpp | Full JWT/JWS/JWE support | Pulls in OpenSSL, heavy for what you need |

JWT with HS256 is three steps: base64url-encode header, base64url-encode payload, HMAC-SHA256 the concatenation. ~100 lines total. libsodium provides `crypto_auth_hmacsha256()`. No asymmetric algorithms needed — you're the only server.

---

### Compression (gzip/deflate)

**Decision: Use zlib**

No real alternative. Standard, everywhere, wrapping `deflate()`/`inflate()` is straightforward.

**Integration:** System package `zlib1g-dev`, found via pkg-config.

---

### Image Processing (avatars, thumbnails)

**Decision: Use stb_image + stb_image_resize**

| Option | Pros | Cons |
|---|---|---|
| stb_image / stb_image_resize | Single-header, no dependencies, public domain | No EXIF, limited formats |
| ImageMagick | Every format, every operation | Massive, security history, complex API |

stb_image handles JPEG, PNG, GIF, BMP — enough for avatars and thumbnails. Both are single-header C libraries. Just `#include` and go.

**Integration:** Download headers into `server/third_party/` or `server/src/util/`. No build system changes.

---

### Media Metadata Extraction (ID3 tags, video metadata)

**Decision: Hand-parsed ID3v2 (built from scratch)**

| Option | Pros | Cons |
|---|---|---|
| TagLib | ID3v1/v2, Vorbis, FLAC, MP4 tags. Clean C++ API | Audio only, external dependency |
| FFmpeg (libavformat) | Reads metadata from everything | Massive dependency, complex build, GPL |
| Hand-parse ID3 | Educational, zero dependencies | Only covers MP3/ID3v2 |

**Implemented:** Custom ID3v2.3/v2.4 parser in MediaService (~300 lines). Extracts title, artist, album, APIC cover art, duration estimation. UTF-16 frames gracefully skipped. Tag read capped at 1MB for safety.

**Cover art:** Extracted as JPEG/PNG from APIC frames, stored in `storage/covers/{fileId}.jpg`.

**Thumbnails:** Generated from uploaded images using stb_image_resize, stored in `storage/thumbnails/{fileId}.jpg`.

**Integration:** No external dependency — entirely custom implementation.

---

### XML Parsing (RSS feeds)

**Decision: pugixml**

| Option | Pros | Cons |
|---|---|---|
| pugixml | Fast, small, XPath support, one .h + one .cpp | Another dependency |
| tinyxml2 | Very small, public domain | No XPath |
| Build your own | — | XML is deceptively complex. Not worth it. |

pugixml is small, fast, and has XPath support useful for extracting RSS items (`//channel/item`).

**Integration:** FetchContent in CMake, or copy the two files into your project.

---

### Configuration File Parsing

**Decision: Build your own (INI-style)**

The `server.conf` file is `key=value`. ~30 lines of code. No library needed.

---

### Logging

**Decision: Build your own (structured JSON)**

Your needs are specific: structured JSON output with request IDs, timestamps, and context fields. A `Logger` class wrapping `fprintf(stderr, ...)` with JSON formatting is ~100 lines. Thread safety is one `std::mutex`.

spdlog is excellent but customizing it for structured JSON takes about as much effort as building your own.

---

### UUID Generation

**Decision: Build your own (v4 random)**

UUID v4 is 122 random bits formatted as hex. Using libsodium's `randombytes_buf()` for randomness, this is ~15 lines.

---

### Base64 Encoding

**Decision: Build your own**

Standard base64 encoding/decoding is ~60 lines. Base64url variant (for JWT) swaps `+/` with `-_`. Or use libsodium's `sodium_bin2base64()`.

---

### External HTTP Client (weather, GitHub, RSS)

**Decision: Use libcurl**

| Option | Pros | Cons |
|---|---|---|
| libcurl | Handles HTTPS, redirects, timeouts, connection pooling | Large dependency, C API |
| cpp-httplib | Header-only, simple, supports HTTPS | Another dependency |
| Build your own | Consistent with project philosophy | Must handle TLS yourself |

External API calls require HTTPS. You should not implement TLS yourself. libcurl is universal, handles TLS correctly, follows redirects, and supports timeouts. Wrapping its C API in an `HttpClient` class is ~150 lines.

**Integration:** System package `libcurl4-openssl-dev`, found via pkg-config.

---

## Frontend Dependencies

### Core Stack (already decided)

- **React** + **TypeScript** + **Vite** — standard, no discussion needed
- **Tailwind CSS** — utility-first, dark mode via `dark:` prefix
- **react-router-dom** — standard SPA routing

### State Management

**Decision: React Context + hooks (no Redux)**

For a small invite-only app, React Context handles everything: auth, theme, media player, WebSocket. Split into focused contexts to avoid re-render issues. If problems arise, Zustand is a clean upgrade — but don't add it preemptively.

### Data Fetching

**Decision: Start with custom hooks, add TanStack Query if needed**

Start with simple `useApi<T>(path)` hooks. WebSocket pushes real-time updates, so aggressive caching isn't critical. If you find yourself building cache invalidation logic, that's the signal to add TanStack Query.

### Markdown Rendering

**Decision: react-markdown + rehype-sanitize**

Safe markdown rendering as React components. No `dangerouslySetInnerHTML`, no XSS risk from user bios, project descriptions, or chat messages.

### Dashboard Grid

**Decision: react-grid-layout**

Draggable, resizable widgets on a grid with layout serialization. The alternative is building a custom grid system, which is a project in itself.

### Audio Waveform

**Decision: wavesurfer.js**

Waveform visualization, click-to-seek, responsive sizing out of the box. Building from Web Audio API + canvas takes days for comparable results.

### Drag and Drop

**Decision: @dnd-kit**

Modern, accessible, tree-shakeable, with sortable list support. react-beautiful-dnd is deprecated. @dnd-kit is its successor.

### Date/Time

**Decision: date-fns**

Tree-shakeable, functional, immutable. `formatDistanceToNow()` for relative timestamps ("2 hours ago") used extensively in activity feeds and chat.

### Icons

**Decision: lucide-react**

Clean, consistent, tree-shakeable. Fork of Feather icons with more icons and active maintenance.

### Charts

**Decision: Custom sparklines first, Recharts if needed later**

System stats sparklines are simple line charts. A custom `<canvas>` sparkline is ~50 lines. Add Recharts only if you need complex charts later.

---

> **See also:** [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) for installation of these dependencies, and [overview.md](overview.md) Dependencies section for how they fit into the architecture.

## Summary Table

| Component | Decision | Type |
|---|---|---|
| JSON | nlohmann/json | CMake FetchContent |
| HTTP parser | Build your own | — |
| WebSocket framing | Build your own | — |
| PostgreSQL client | libpq | System package |
| Password hashing | libsodium (Argon2id) | System package |
| JWT | Build your own (HS256) | — |
| Compression | zlib | System package |
| Image processing | stb_image / stb_image_resize | Vendored headers |
| Audio metadata | Hand-parsed ID3v2 | — |
| XML/RSS parsing | pugixml | FetchContent or vendored |
| Config parsing | Build your own | — |
| Logging | Build your own | — |
| UUID generation | Build your own | — |
| Base64 | Build your own | — |
| HTTP client (outbound) | libcurl | System package |
| React routing | react-router-dom | npm |
| State management | React Context + hooks | — |
| Data fetching | Custom hooks (TanStack Query later) | npm (deferred) |
| Markdown | react-markdown + rehype-sanitize | npm |
| Dashboard grid | react-grid-layout | npm |
| Audio waveform | wavesurfer.js | npm |
| Drag and drop | @dnd-kit | npm |
| Date/time | date-fns | npm |
| Icons | lucide-react | npm |
| Charts | Custom sparklines (Recharts later) | npm (deferred) |

**System packages:** libpq-dev, libsodium-dev, zlib1g-dev, libcurl4-openssl-dev
**FetchContent:** nlohmann/json, Catch2
**Vendored:** stb_image, stb_image_resize
**npm:** react-router-dom, tailwindcss, react-markdown, rehype-sanitize, react-grid-layout, wavesurfer.js, @dnd-kit/core, @dnd-kit/sortable, date-fns, lucide-react

---

## Related Documents

| Document | Relationship |
|---|---|
| [overview.md](overview.md) | Dependencies section lists these libraries; Technology Stack context |
| [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) | CMakeLists.txt and system dep install implement these decisions |
| [archive/learning_roadmap.md](archive/learning_roadmap.md) | Library choices determine study topics per phase |
| [archive/architectural_concerns.md](archive/architectural_concerns.md) | Dependency security (3.7) and performance constraints |
