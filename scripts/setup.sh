#!/bin/bash
set -e

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

echo -e "${GREEN}=== Forge Setup ===${NC}"

# ──────────────────────────────────────────────
# 1. Check system dependencies (no sudo)
# ──────────────────────────────────────────────
echo -e "${GREEN}[1/6] Checking system dependencies...${NC}"
for cmd in cmake g++ node npm psql pkg-config; do
    if ! command -v $cmd &> /dev/null; then
        echo "ERROR: $cmd not found. Install it first (see README.md Prerequisites)."
        exit 1
    fi
done
echo "All dependencies found."
# Optional: ffmpeg decodes audio for the media visualizer (ffmpeg_path in server.conf).
if ! command -v ffmpeg &> /dev/null; then
    echo "WARNING: ffmpeg not found; GET /api/v1/media/:id/visual will return 503."
    echo "         Install it with: sudo apt install -y ffmpeg"
fi

# Check Node.js version (minimum v20)
NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 20 ]; then
    echo -e "${RED}ERROR: Node.js v20+ required, found $(node -v).${NC}"
    exit 1
fi
echo "Node.js version OK: $(node -v)"

# ──────────────────────────────────────────────
# 2. Check PostgreSQL connection
# ──────────────────────────────────────────────
echo -e "${GREEN}[2/6] Checking PostgreSQL connection...${NC}"
if PGPASSWORD=forge_dev_password psql -U forge -d forge -h localhost -c "SELECT 1;" &> /dev/null; then
    echo "Database connection OK."
else
    echo "ERROR: Cannot connect to PostgreSQL."
    echo "Make sure the 'forge' user and database exist."
    echo "See README.md Prerequisites for PostgreSQL setup."
    exit 1
fi

# ──────────────────────────────────────────────
# 3. Run database migration
# ──────────────────────────────────────────────
echo -e "${GREEN}[3/6] Database migrations...${NC}"
echo "Skipped: forge-server applies all pending migrations on startup."
echo "Boot it once (./scripts/dev.sh or server/build/forge-server) before running ./forge-tests."

# ──────────────────────────────────────────────
# 4. Build C++ server
# ──────────────────────────────────────────────
echo -e "${GREEN}[4/6] Building C++ server...${NC}"
cd "$PROJECT_ROOT/server"
mkdir -p build && cd build
cmake .. -DCMAKE_BUILD_TYPE=Debug
make -j$(nproc)
echo "Server built: server/build/forge-server"

# ──────────────────────────────────────────────
# 5. Install frontend dependencies
# ──────────────────────────────────────────────
echo -e "${GREEN}[5/6] Installing frontend dependencies...${NC}"
cd "$PROJECT_ROOT/frontend"
npm install
echo "Frontend dependencies installed."

# ──────────────────────────────────────────────
# 6. Build frontend
# ──────────────────────────────────────────────
echo -e "${GREEN}[6/6] Building frontend...${NC}"
npm run build
echo "Frontend built: frontend/dist/"

echo ""
echo -e "${GREEN}Setup complete!${NC}"
echo ""
echo "To start development:  ./scripts/dev.sh"
echo "To run tests:          cd server/build && ./forge-tests"
echo "To serve production:   cd server/build && ./forge-server"
echo "  (serves frontend/dist/ on http://127.0.0.1:8080)"
