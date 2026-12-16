// When ASAN/LSAN is linked in (Debug builds), point LeakSanitizer at the
// project's suppression file even for direct ./forge-tests invocations.
// ctest already passes LSAN_OPTIONS via catch_discover_tests; this hook
// covers the non-ctest path without relying on operator-set env vars.
//
// The suppression file path is baked in at compile time from CMAKE_SOURCE_DIR
// via the FORGE_LSAN_SUPP_PATH definition in CMakeLists.txt.

#if defined(__has_feature)
#  if __has_feature(address_sanitizer)
#    define FORGE_ASAN_ENABLED 1
#  endif
#endif
#if !defined(FORGE_ASAN_ENABLED) && defined(__SANITIZE_ADDRESS__)
#  define FORGE_ASAN_ENABLED 1
#endif

#ifdef FORGE_ASAN_ENABLED
#  ifndef FORGE_LSAN_SUPP_PATH
#    error "FORGE_LSAN_SUPP_PATH must be defined by the build system"
#  endif

extern "C" const char* __lsan_default_options() {
    return "suppressions=" FORGE_LSAN_SUPP_PATH;
}
#endif
