#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace forge::constants {

// File streaming
inline constexpr size_t FILE_CHUNK_SIZE = 65536;  // 64KB

// Invite defaults
inline constexpr int DEFAULT_INVITE_EXPIRY_HOURS = 24;
inline constexpr int DEFAULT_LIST_LIMIT = 50;
inline constexpr int MAX_LIST_LIMIT = 100;

// Server defaults
inline constexpr int DEFAULT_PORT = 8080;
inline constexpr int DEFAULT_MAX_CONNECTIONS = 1024;
inline constexpr int DEFAULT_TIMEOUT_SECONDS = 60;
inline constexpr int LISTEN_BACKLOG = 128;
// E7: seconds to keep trying the database at startup before exiting 1 (systemd restarts
// Forge). Stays under deploy.sh's 30 s health wait.
inline constexpr int DB_STARTUP_RETRY_SECONDS = 20;

// Chunked uploads
inline constexpr int DEFAULT_UPLOAD_CHUNK_SIZE = 5242880;  // 5MB
inline constexpr int MAX_UPLOAD_CHUNKS = 10000;
inline constexpr int CHUNKED_UPLOAD_EXPIRY_HOURS = 24;

// CORS
inline constexpr int CORS_MAX_AGE_SECONDS = 86400;

// Avatars: Cache-Control max-age for served /storage/avatars/ files.
// Separate from CORS_MAX_AGE_SECONDS (preflight cache) so either can change alone.
inline constexpr int AVATAR_CACHE_MAX_AGE_SECONDS = 86400;

// Auth
inline constexpr const char* BEARER_PREFIX = "Bearer ";
inline constexpr size_t BEARER_PREFIX_LENGTH = 7;

// Share links
inline constexpr int MAX_SHARE_EXPIRY_HOURS = 8760;  // 1 year

// Validation
// New passwords only (public-Forge N6); existing shorter ones still sign in.
inline constexpr size_t MIN_PASSWORD_LENGTH = 12;
// E3: upper bound, in characters (UTF-8 code points), checked when a password is set.
inline constexpr size_t MAX_PASSWORD_LENGTH = 256;
inline constexpr size_t MAX_DISPLAY_NAME_LENGTH = 64;
inline const std::string USERNAME_PATTERN = "^[a-zA-Z0-9_]{3,32}$";

// Compression
inline constexpr size_t GZIP_MIN_BODY_SIZE = 1024;  // 1KB minimum for compression

// WebSocket
inline constexpr uint64_t MAX_WEBSOCKET_FRAME_SIZE = 16 * 1024 * 1024;  // 16 MB

// General rate limiting
inline constexpr int GENERAL_RATE_LIMIT_MAX = 60;
inline constexpr int GENERAL_RATE_LIMIT_REFILL = 10;

// Per-connection WebSocket message rate limiting (chat:* actions; presence and
// stats frames are exempt). Burst of MAX, sustained REFILL tokens/second.
inline constexpr int WS_RATE_LIMIT_MAX = 30;
inline constexpr int WS_RATE_LIMIT_REFILL = 15;

// Input validation max lengths
inline constexpr size_t MAX_CHANNEL_NAME_LENGTH = 128;
inline constexpr size_t MAX_MESSAGE_LENGTH = 10000;
inline constexpr size_t MAX_PROJECT_DESCRIPTION_LENGTH = 50000;
inline constexpr size_t MAX_URL_LENGTH = 2048;
inline constexpr size_t MAX_FOLDER_NAME_LENGTH = 255;
inline constexpr size_t MAX_EVENT_TITLE_LENGTH = 255;
inline constexpr size_t MAX_SEARCH_QUERY_LENGTH = 500;

} // namespace forge::constants
