#!/bin/bash
set -e
TASK_ROOT="$(cd "$(dirname "$0")" && pwd)"
TASK_ARCH="$(uname -m)"
if [ "$TASK_ARCH" = "arm64" ]; then TASK_ARCH=arm64; else TASK_ARCH=x64; fi
TASK_NODE="$TASK_ROOT/runtime/node-darwin-$TASK_ARCH/node"
if [ ! -f "$TASK_NODE" ]; then
  echo "缺少 Mac 版包内 Node，请使用包含 macOS 运行环境的 CodeR 交付包。"
  exit 1
fi
chmod +x "$TASK_NODE"
TASK_LOG_DIR="${CODER_CONFIG_DIR:-$HOME/.coder}/logs"
mkdir -p "$TASK_LOG_DIR"
TASK_LOG="$TASK_LOG_DIR/installer-bootstrap.log"
nohup "$TASK_NODE" "$TASK_ROOT/scripts/installer-server.mjs" "$@" >>"$TASK_LOG" 2>&1 &
TASK_PID=$!
sleep 0.3
if ! kill -0 "$TASK_PID" 2>/dev/null; then
  echo "无法打开 CodeR 安装界面，请查看日志：$TASK_LOG"
  exit 1
fi
echo "已打开 CodeR 安装与启动界面。"
