#!/bin/bash
set -e

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[0;33m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
SERVER_BUILD="$PROJECT_ROOT/server/build"

# Build server — only run cmake if CMakeCache is missing
echo -e "${GREEN}Building server...${NC}"
mkdir -p "$SERVER_BUILD"
if [ ! -f "$SERVER_BUILD/CMakeCache.txt" ]; then
    echo -e "${YELLOW}Running cmake (first time or cache cleared)...${NC}"
    cmake -S "$PROJECT_ROOT/server" -B "$SERVER_BUILD" -DCMAKE_BUILD_TYPE=Debug
fi
cmake --build "$SERVER_BUILD" -j "$(nproc)"

# Check for frontend build
if [ ! -f "$PROJECT_ROOT/frontend/dist/index.html" ]; then
    echo -e "${RED}Frontend build not found (frontend/dist/index.html missing).${NC}"
    read -p "Build frontend now? [Y/n] " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Nn]$ ]]; then
        echo -e "${GREEN}Building frontend...${NC}"
        cd "$PROJECT_ROOT/frontend"
        npm run build
    else
        echo -e "${RED}Warning: Server will start without frontend assets.${NC}"
    fi
fi

# Start C++ server in background (must run from build dir for relative config paths)
echo -e "${GREEN}Starting C++ server on :8080...${NC}"
(cd "$SERVER_BUILD" && ./forge-server) &
SERVER_PID=$!

# Wait for server to be ready
echo -n "Waiting for server..."
for i in $(seq 1 30); do
    if curl -sf http://127.0.0.1:8080/api/health > /dev/null 2>&1; then
        echo -e " ${GREEN}ready${NC}"
        break
    fi
    if ! kill -0 $SERVER_PID 2>/dev/null; then
        echo -e " ${RED}server exited unexpectedly${NC}"
        exit 1
    fi
    sleep 0.5
    echo -n "."
done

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
