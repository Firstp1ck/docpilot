#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$ROOT"

VITE_PID=""
APP_PID=""
CLEANED=0

stop_group() {
  local pid="$1"
  [[ -n "$pid" ]] || return 0
  # Signal the entire process group started via setsid so npm/vite/cargo children exit too.
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.2
  done
  kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
}

cleanup() {
  (( CLEANED )) && return 0
  CLEANED=1
  trap - EXIT INT TERM
  stop_group "$APP_PID"
  stop_group "$VITE_PID"
}
trap cleanup EXIT INT TERM

if curl -sf --max-time 1 http://127.0.0.1:1420/ >/dev/null 2>&1; then
  echo "Port 1420 is already in use. Stop the existing Vite process first, then rerun ./start.sh." >&2
  exit 1
fi

setsid npm run dev:editor &
VITE_PID=$!

for _ in $(seq 1 100); do
  if ! kill -0 "$VITE_PID" 2>/dev/null; then
    echo "Vite dev server exited unexpectedly." >&2
    exit 1
  fi
  if curl -sf --max-time 1 http://127.0.0.1:1420/ >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

if ! curl -sf --max-time 1 http://127.0.0.1:1420/ >/dev/null 2>&1; then
  echo "Timed out waiting for Vite dev server on http://127.0.0.1:1420/." >&2
  exit 1
fi

setsid cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --bin docpilot &
APP_PID=$!
wait "$APP_PID"
