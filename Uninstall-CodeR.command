#!/bin/bash
set -e
TASK_ROOT="$(cd "$(dirname "$0")" && pwd)"
TASK_ARCH="$(uname -m)"
if [ "$TASK_ARCH" = "arm64" ]; then TASK_ARCH=arm64; else TASK_ARCH=x64; fi
TASK_NODE="$TASK_ROOT/runtime/node-darwin-$TASK_ARCH/node"
if [ ! -f "$TASK_NODE" ]; then
  echo "缺少包内 Mac Node，请重新完整解压 CodeR 安装包。"
  exit 1
fi
chmod +x "$TASK_NODE"
cd "${TMPDIR:-/tmp}"
"$TASK_NODE" "$TASK_ROOT/scripts/uninstall.mjs"
echo "已打开 CodeR 卸载界面。"
