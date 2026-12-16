# Build System Reference

## CMakeLists.txt

```cmake
cmake_minimum_required(VERSION 3.16)
project(forge-server VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# ──────────────────────────────────────────────
# Compiler warnings
# ──────────────────────────────────────────────
set(FORGE_WARNINGS
    -Wall
    -Wextra
    -Wpedantic
    -Wshadow
    -Wconversion
    -Wsign-conversion
    -Wnon-virtual-dtor
    -Wold-style-cast
    -Wcast-align
    -Wunused
    -Woverloaded-virtual
    -Wmisleading-indentation
    -Wduplicated-cond
    -Wduplicated-branches
    -Wlogical-op
    -Wnull-dereference
    -Wdouble-promotion
    -Wformat=2
    -Wno-unused-parameter  # Allow unused params in virtual method overrides
)

# ──────────────────────────────────────────────
# Build types
# ──────────────────────────────────────────────
if(CMAKE_BUILD_TYPE STREQUAL "Debug")
    message(STATUS "Debug build: enabling sanitizers")
    set(CMAKE_CXX_FLAGS_DEBUG "${CMAKE_CXX_FLAGS_DEBUG} -g -O0 -fsanitize=address,undefined -fno-omit-frame-pointer")
    set(CMAKE_EXE_LINKER_FLAGS_DEBUG "${CMAKE_EXE_LINKER_FLAGS_DEBUG} -fsanitize=address,undefined")
elseif(CMAKE_BUILD_TYPE STREQUAL "Release")
    message(STATUS "Release build: optimizations enabled")
    set(CMAKE_CXX_FLAGS_RELEASE "${CMAKE_CXX_FLAGS_RELEASE} -O2 -DNDEBUG")
endif()

# ──────────────────────────────────────────────
# Find system libraries
# ──────────────────────────────────────────────
find_package(PkgConfig REQUIRED)

# PostgreSQL (libpq)
pkg_check_modules(LIBPQ REQUIRED libpq)

# libsodium
pkg_check_modules(SODIUM REQUIRED libsodium)

# zlib
find_package(ZLIB REQUIRED)

# pthreads
find_package(Threads REQUIRED)

# ──────────────────────────────────────────────
# Fetch third-party header-only libraries
# ──────────────────────────────────────────────
include(FetchContent)

FetchContent_Declare(
    json
    GIT_REPOSITORY https://github.com/nlohmann/json.git
    GIT_TAG        v3.11.3
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(json)

# ──────────────────────────────────────────────
# Server executable
# ──────────────────────────────────────────────
file(GLOB_RECURSE FORGE_SOURCES
    src/*.cpp
)

# Exclude test files from main build
list(FILTER FORGE_SOURCES EXCLUDE REGEX ".*test.*\\.cpp$")

add_executable(forge-server ${FORGE_SOURCES})

target_include_directories(forge-server PRIVATE
    ${CMAKE_SOURCE_DIR}/src
    ${LIBPQ_INCLUDE_DIRS}
    ${SODIUM_INCLUDE_DIRS}
)

target_link_libraries(forge-server PRIVATE
    ${LIBPQ_LIBRARIES}
    ${SODIUM_LIBRARIES}
    ZLIB::ZLIB
    Threads::Threads
    nlohmann_json::nlohmann_json
)

target_compile_options(forge-server PRIVATE ${FORGE_WARNINGS})

# ──────────────────────────────────────────────
# Test executable
# ──────────────────────────────────────────────
enable_testing()

# Collect test sources + required library sources (exclude main.cpp)
file(GLOB_RECURSE TEST_SOURCES tests/*.cpp)
file(GLOB_RECURSE LIB_SOURCES src/*.cpp)
list(FILTER LIB_SOURCES EXCLUDE REGEX ".*main\\.cpp$")

add_executable(forge-tests ${TEST_SOURCES} ${LIB_SOURCES})

target_include_directories(forge-tests PRIVATE
    ${CMAKE_SOURCE_DIR}/src
    ${LIBPQ_INCLUDE_DIRS}
    ${SODIUM_INCLUDE_DIRS}
)

target_link_libraries(forge-tests PRIVATE
    ${LIBPQ_LIBRARIES}
    ${SODIUM_LIBRARIES}
    ZLIB::ZLIB
    Threads::Threads
    nlohmann_json::nlohmann_json
)

target_compile_options(forge-tests PRIVATE ${FORGE_WARNINGS})

add_test(NAME forge-tests COMMAND forge-tests)

# ──────────────────────────────────────────────
# Install
# ──────────────────────────────────────────────
install(TARGETS forge-server DESTINATION bin)
```

## Build Commands

### Server (C++)

```bash
# Create build directory
mkdir -p server/build && cd server/build

# Configure (Debug, with sanitizers)
cmake .. -DCMAKE_BUILD_TYPE=Debug

# Configure (Release, optimized)
cmake .. -DCMAKE_BUILD_TYPE=Release

# Build
make -j$(nproc)

# Run server
./forge-server ../config/server.conf

# Run tests
make test
# Or directly:
./forge-tests
```

### Frontend (React)

```bash
cd frontend

# Install dependencies
npm install

# Development server (with proxy to C++ server)
npm run dev
# → http://localhost:3000, proxies /api and /ws to localhost:8080

# Production build
npm run build
# → Output in frontend/dist/

# Type checking
npx tsc --noEmit

# Lint
npx eslint src/
```

## scripts/dev.sh

Start both servers for development:

```bash
#!/bin/bash
set -e

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Build server if needed
echo -e "${GREEN}Building server...${NC}"
cd "$PROJECT_ROOT/server"
mkdir -p build && cd build
cmake .. -DCMAKE_BUILD_TYPE=Debug
make -j$(nproc)

# Start C++ server in background
echo -e "${GREEN}Starting C++ server on :8080...${NC}"
./forge-server ../config/server.conf &
SERVER_PID=$!

# Start Vite dev server in background
echo -e "${GREEN}Starting Vite dev server on :3000...${NC}"
cd "$PROJECT_ROOT/frontend"
npm run dev &
VITE_PID=$!

# Cleanup on exit
cleanup() {
    echo -e "\n${RED}Shutting down...${NC}"
    kill $SERVER_PID 2>/dev/null || true
    kill $VITE_PID 2>/dev/null || true
    wait $SERVER_PID 2>/dev/null || true
    wait $VITE_PID 2>/dev/null || true
    echo -e "${GREEN}Done.${NC}"
}
trap cleanup EXIT INT TERM

echo -e "${GREEN}Development servers running.${NC}"
echo "  C++ server: http://localhost:8080"
echo "  Vite dev:   http://localhost:3000"
echo "Press Ctrl+C to stop."

# Wait for either process to exit
wait
```

## scripts/setup.sh

First-time project setup:

```bash
#!/bin/bash
set -e

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${GREEN}=== Forge Setup ===${NC}"

# ──────────────────────────────────────────────
# 1. Install system dependencies
# ──────────────────────────────────────────────
echo -e "${GREEN}Installing system dependencies...${NC}"
sudo apt-get update
sudo apt-get install -y \
    build-essential \
    cmake \
    pkg-config \
    libpq-dev \
    libsodium-dev \
    zlib1g-dev \
    postgresql \
    postgresql-client \
    nodejs \
    npm

# Verify versions
echo "GCC: $(gcc --version | head -1)"
echo "CMake: $(cmake --version | head -1)"
echo "Node: $(node --version)"
echo "npm: $(npm --version)"
echo "PostgreSQL: $(pg_config --version)"

# ──────────────────────────────────────────────
# 2. PostgreSQL setup
# ──────────────────────────────────────────────
echo -e "${GREEN}Setting up PostgreSQL...${NC}"

# Start PostgreSQL if not running
sudo systemctl start postgresql || sudo service postgresql start

# Create user and database
sudo -u postgres psql -c "CREATE USER forge WITH PASSWORD 'forge_dev_password';" 2>/dev/null || echo "User 'forge' already exists"
sudo -u postgres psql -c "CREATE DATABASE forge OWNER forge;" 2>/dev/null || echo "Database 'forge' already exists"
sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE forge TO forge;"

echo "PostgreSQL database 'forge' ready."

# ──────────────────────────────────────────────
# 3. Build C++ server
# ──────────────────────────────────────────────
echo -e "${GREEN}Building C++ server...${NC}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_ROOT/server"
mkdir -p build && cd build
cmake .. -DCMAKE_BUILD_TYPE=Debug
make -j$(nproc)

echo "Server built successfully."

# ──────────────────────────────────────────────
# 4. Install frontend dependencies
# ──────────────────────────────────────────────
echo -e "${GREEN}Installing frontend dependencies...${NC}"
cd "$PROJECT_ROOT/frontend"
npm install

echo "Frontend dependencies installed."

# ──────────────────────────────────────────────
# 5. Create storage directory
# ──────────────────────────────────────────────
mkdir -p "$PROJECT_ROOT/server/storage"
mkdir -p "$PROJECT_ROOT/server/storage/temp"
mkdir -p "$PROJECT_ROOT/server/storage/thumbnails"

echo -e "${GREEN}=== Setup complete! ===${NC}"
echo ""
echo "To start development:"
echo "  ./scripts/dev.sh"
echo ""
echo "Or manually:"
echo "  Server: cd server/build && ./forge-server ../config/server.conf"
echo "  Frontend: cd frontend && npm run dev"
```

## System Package List (Ubuntu/Debian)

| Package | Purpose |
|---|---|
| `build-essential` | GCC, G++, make |
| `cmake` | Build system for C++ server |
| `pkg-config` | Find library flags (libpq, libsodium) |
| `libpq-dev` | PostgreSQL client library (headers + .so) |
| `libsodium-dev` | Argon2, SHA-256, HMAC, random bytes |
| `zlib1g-dev` | Gzip compression for HTTP responses |
| `postgresql` | PostgreSQL server |
| `postgresql-client` | psql CLI for database management |
| `nodejs` | JavaScript runtime for frontend tooling |
| `npm` | Node package manager |

### Optional packages

| Package | Purpose |
|---|---|
| `libssl-dev` | OpenSSL for HTTPS/TLS support |
| `gdb` | Debugger |
| `valgrind` | Memory leak detection |
| `linux-tools-common` | perf profiling |
| `wrk` | HTTP load testing tool |

## Compiler Warning Flags Explained

| Flag | Purpose |
|---|---|
| `-Wall` | Enable common warnings |
| `-Wextra` | Enable extra warnings beyond -Wall |
| `-Wpedantic` | Warn on non-standard C++ |
| `-Wshadow` | Warn when variable shadows another |
| `-Wconversion` | Warn on implicit type conversions that may lose data |
| `-Wsign-conversion` | Warn on signed/unsigned conversion |
| `-Wnon-virtual-dtor` | Warn on classes with virtual functions but non-virtual destructor |
| `-Wold-style-cast` | Warn on C-style casts (use static_cast etc.) |
| `-Wcast-align` | Warn on casts that increase alignment |
| `-Wunused` | Warn on unused variables, functions, etc. |
| `-Woverloaded-virtual` | Warn when derived class hides base virtual function |
| `-Wmisleading-indentation` | Warn when indentation doesn't match control flow |
| `-Wduplicated-cond` | Warn on duplicated conditions in if-else |
| `-Wduplicated-branches` | Warn on duplicated if-else branches |
| `-Wlogical-op` | Warn on suspicious logical operations |
| `-Wnull-dereference` | Warn on null pointer dereference paths |
| `-Wdouble-promotion` | Warn on float→double implicit promotion |
| `-Wformat=2` | Warn on printf/scanf format string issues |

## ASan (AddressSanitizer) for Debug Builds

Enabled via `-fsanitize=address,undefined` in Debug mode.

**What it catches:**
- Buffer overflows (stack, heap, global)
- Use-after-free
- Double-free
- Memory leaks
- Stack buffer overflow
- Undefined behavior (UBSan): signed overflow, null dereference, alignment, shift, etc.

**Impact:**
- ~2x slower execution
- ~3x memory usage
- Must not ship in production (disable in Release build)

**Environment variables:**
```bash
# Show leak report on exit
export ASAN_OPTIONS=detect_leaks=1

# Halt on first error (easier debugging)
export ASAN_OPTIONS=halt_on_error=1

# More detailed stack traces
export ASAN_OPTIONS=symbolize=1
```

**Common false positives:**
- libpq internal allocations (suppress with ASAN_OPTIONS=suppressions=asan.supp)
- System library allocations

## Frontend package.json (Key Entries)

```json
{
  "name": "forge-frontend",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "preview": "vite preview",
    "lint": "eslint src/",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "react": "^18.2.0",
    "react-dom": "^18.2.0",
    "react-router-dom": "^6.20.0",
    "react-markdown": "^9.0.0",
    "react-grid-layout": "^1.4.0",
    "date-fns": "^3.0.0",
    "lucide-react": "^0.300.0"
  },
  "devDependencies": {
    "@types/react": "^18.2.0",
    "@types/react-dom": "^18.2.0",
    "@types/react-grid-layout": "^1.3.0",
    "@vitejs/plugin-react": "^4.2.0",
    "autoprefixer": "^10.4.0",
    "eslint": "^8.55.0",
    "postcss": "^8.4.0",
    "tailwindcss": "^3.4.0",
    "typescript": "^5.3.0",
    "vite": "^5.0.0"
  }
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| libpq not found during cmake | `libpq-dev` not installed | `sudo apt install libpq-dev` |
| libsodium not found | `libsodium-dev` not installed | `sudo apt install libsodium-dev` |
| Linker errors for crypto functions | Missing `-lsodium` in link flags | Verify `pkg_check_modules(SODIUM REQUIRED libsodium)` |
| Frontend can't reach API | Vite proxy not configured | Add proxy config in `vite.config.ts` |
| Production build missing files | Frontend not built before server start | Run `npm run build` in frontend/ first |
| ASan reports leak in libpq | libpq allocates connection memory freed at program exit | Add suppression file or ignore these leaks |
| Build fails on fresh clone | Submodules not initialized or deps not installed | Run `scripts/setup.sh` |
| CMake can't find nlohmann/json | FetchContent not run | Ensure `FetchContent_MakeAvailable(json)` is called |
| Different behavior in Debug vs Release | ASan catches UB that happens to "work" in Release | Fix the UB — it's a real bug, not a false positive |
