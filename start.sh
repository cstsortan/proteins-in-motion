#!/usr/bin/env bash
# One command: install, build the data, build the app and serve it (http://localhost:5173, or the next free port)
#   ./start.sh          production build (what to show people)
#   ./start.sh --dev    development server with hot reload
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' 2>/dev/null || { echo "Node.js 20 or newer is required (found: $(node --version 2>/dev/null || echo none))." >&2; exit 1; }

if [ ! -d "$ROOT/node_modules" ] || [ "$ROOT/package-lock.json" -nt "$ROOT/node_modules/.package-lock.json" ]; then
    echo "[start] installing JavaScript dependencies"
    npm --prefix "$ROOT" install --no-fund --no-audit
fi
bash "$ROOT/scripts/build-data.sh"

if [ "${1:-}" = "--dev" ]; then
    exec npm --prefix "$ROOT" run dev
fi
echo "[start] building the app"
npm --prefix "$ROOT" run build
echo "[start] starting the server. Open the address it prints below (http://localhost:5173 unless that port is taken)"
echo "[start] in Chrome, Edge or Safari for WebGPU, or any browser with WebGL 2."
exec npm --prefix "$ROOT" run preview
