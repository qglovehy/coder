#!/usr/bin/env bash
set -euo pipefail
umask 077
TASK_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
case "$(uname -m)" in
  x86_64) TASK_ARCH=x64 ;;
  aarch64|arm64) TASK_ARCH=arm64 ;;
  *) echo '仅支持 Linux x64 / ARM64。'; exit 1 ;;
esac
TASK_NODE="$TASK_ROOT/runtime/node-linux-$TASK_ARCH/bin/node"
if [ ! -f "$TASK_NODE" ]; then
  TASK_NODE="$(command -v node || true)"
fi
if [ -z "$TASK_NODE" ]; then
  echo '请先安装完整 Node.js 24 或更新版本（含 npm），再运行 bash Start-CodeR.sh。'
  exit 1
fi
"$TASK_NODE" -e 'const major = Number(process.versions.node.split(".")[0]); if (major < 24) { console.error("需要 Node.js >= 24"); process.exit(1) }'
if [ "${1:-}" = '--install' ]; then
  shift
  exec "$TASK_NODE" "$TASK_ROOT/scripts/install-linux.mjs" "$@"
fi
exec "$TASK_NODE" "$TASK_ROOT/scripts/installer-server.mjs" --server "$@"
