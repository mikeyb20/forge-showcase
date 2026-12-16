#pragma once

namespace forge::test {

inline constexpr int SERVER_TEST_PORT      = 18923;
inline constexpr int EDGE_TEST_PORT        = 18924;
inline constexpr int AUTH_TEST_PORT        = 18926;
inline constexpr int PROFILE_TEST_PORT     = 18928;
inline constexpr int AVATAR_TEST_PORT      = 18929;
inline constexpr int ACTIVITY_TEST_PORT    = 18931;
inline constexpr int MULTIPART_TEST_PORT   = 18930;
inline constexpr int CHAT_TEST_PORT        = 18932;
inline constexpr int PLAYLIST_TEST_PORT    = 18934;
inline constexpr int NOTIFICATION_TEST_PORT = 18935;
inline constexpr int PROJECT_TEST_PORT     = 18936;
inline constexpr int SEARCH_TEST_PORT      = 18937;
inline constexpr int DASHBOARD_TEST_PORT   = 18938;
inline constexpr int SECURITY_TEST_PORT    = 18939;
// Note: test_performance.cpp uses 18940 (PERF_TEST_PORT) and
// test_chunked_upload.cpp uses 18941 (CHUNK_TEST_PORT) privately.
inline constexpr int INVITE_TEST_PORT      = 18942;
inline constexpr int DEVICE_TEST_PORT      = 18943;
inline constexpr int PUSH_TEST_PORT        = 18944;
inline constexpr int VISUAL_TEST_PORT      = 18949;
inline constexpr int READYZ_TEST_PORT      = 18950;
inline constexpr int READYZ_BAD_TEST_PORT  = 18951;
inline constexpr int STARTUP_DB_TEST_PORT  = 18957;  // E7, test_startup_db.cpp
inline constexpr int STARTUP_DB_RELAY_PORT = 18958;  // the test's Postgres relay
inline constexpr int STARTUP_DB_NODB_TEST_PORT = 18959;
// test_cover_shades 18952, test_ui_prefs 18953, test_games 18954, test_off_loop 18956.

} // namespace forge::test
