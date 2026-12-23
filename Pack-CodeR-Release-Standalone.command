#!/bin/bash
set -e
TASK_ROOT="$(cd "$(dirname "$0")" && pwd)"
TASK_ARCH="$(uname -m)"
if [ "$TASK_ARCH" = "arm64" ]; then TASK_ARCH=arm64; else TASK_ARCH=x64; fi
TASK_NODE="$TASK_ROOT/runtime/node-darwin-$TASK_ARCH/node"
if [ ! -f "$TASK_NODE" ]; then TASK_NODE="$(command -v node || true)"; fi
if [ ! -f "$TASK_NODE" ]; then
  echo "Install Node.js 24+ and run npm install before packaging."
  read -r -p "Press Return to close."
  exit 1
fi
cd "$TASK_ROOT"
if "$TASK_NODE" "$TASK_ROOT/scripts/pack-standalone.mjs" --flavor release "$@"; then
  read -r -p "Standalone package is ready. Press Return to close."
else
  read -r -p "Standalone packaging failed. Press Return to close."
  exit 1
fi
