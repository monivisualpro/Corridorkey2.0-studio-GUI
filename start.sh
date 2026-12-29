#!/usr/bin/env sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Moni Visual Pro
# One-step launcher for macOS and Linux.
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org"; exit 1; }
[ -d node_modules ] || npm install --no-audit --no-fund
[ -f dist/index.html ] || npm run build
echo "Opening http://localhost:${PORT:-3000}"
( sleep 2; (command -v xdg-open >/dev/null && xdg-open "http://localhost:${PORT:-3000}") || (command -v open >/dev/null && open "http://localhost:${PORT:-3000}") || true ) &
exec npm start
