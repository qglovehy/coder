#!/usr/bin/env sh
set -eu
umask 022

unit=coder-host-proxy
units=/etc/systemd/system
socket_file=$units/$unit.socket
service_file=$units/$unit.service
marker='# Managed by the CodeR Docker installer'

# 验证 CodeR 容器能否连接 Compose 映射的宿主机端口，无需请求外部站点。
gateway_reachable() {
  docker compose exec -T coder node -e '
    const socket = require("node:net").connect(7890, "host.docker.internal")
    socket.setTimeout(2000)
    socket.once("connect", () => socket.destroy())
    socket.once("timeout", () => process.exit(1))
    socket.once("error", () => process.exit(1))
  ' </dev/null >/dev/null 2>&1
}

# 清理安装器拥有的 socket 和服务，包括配置中途失败时生成的文件。
remove_units() {
  systemctl disable --now "$unit.socket" &&
    systemctl stop "$unit.service" &&
    rm -f -- "$socket_file" "$service_file" &&
    systemctl daemon-reload
}

case "$1" in
  setup)
    if ! docker compose exec -T coder sh -c \
      '[ "$CODER_HOST_PROXY" = http://host.docker.internal:7890 ]' </dev/null; then
      exit 0
    fi
    if ! command -v ss >/dev/null || ! ss -H -4ltn 'sport = :7890' |
      awk '$4 == "127.0.0.1:7890" { found=1 } END { exit !found }'; then
      exit 0
    fi
    ;;
  remove)
    if ! grep -Fxq -- "$marker" "$socket_file" 2>/dev/null ||
      ! grep -Fxq -- "$marker" "$service_file" 2>/dev/null; then
      exit 0
    fi
    ;;
  *) exit 2 ;;
esac

[ "$(id -u)" -eq 0 ] && [ -d /run/systemd/system ] || exit 1
exec 9>>/run/coder-host-proxy.lock
flock -w 10 9

if [ "$1" = remove ]; then
  if [ ! -e "$socket_file" ] && [ ! -e "$service_file" ]; then
    exit 0
  fi
  # 其他 CodeR Compose 部署可能共用这个宿主机端口。
  remaining=$(docker ps -a --format '{{.Image}}' --filter 'label=com.docker.compose.service=coder')
  if ! printf '%s\n' "$remaining" | grep -q '^coder/server:'; then
    remove_units
  fi
  exit 0
fi

if gateway_reachable; then
  exit 0
fi

gateway=$(docker compose exec -T coder getent ahostsv4 host.docker.internal </dev/null |
  awk 'NR == 1 { print $1 }')
bridge=$(docker network inspect --format '{{index .Options "com.docker.network.bridge.name"}}' bridge)
case "$gateway" in ''|*[!0-9.]*) exit 1 ;; esac
[ -n "$bridge" ] && ip -o -4 addr show dev "$bridge" scope global |
  awk -v gateway="$gateway" '{ split($4, address, "/"); if (address[1] == gateway) found=1 } END { exit !found }' || exit 1

for proxy in /usr/lib/systemd/systemd-socket-proxyd /lib/systemd/systemd-socket-proxyd; do
  if [ -x "$proxy" ]; then
    break
  fi
done
[ -x "$proxy" ] || exit 1

# 已有自定义文件由管理员维护，安装器只创建自己的服务。
for file in "$socket_file" "$service_file"; do
  if [ -e "$file" ] || [ -L "$file" ]; then
    exit 1
  fi
done

trap 'status=$?; if [ "$status" -ne 0 ]; then
  systemctl disable --now "$unit.socket" >/dev/null 2>&1 || true
  systemctl stop "$unit.service" >/dev/null 2>&1 || true
  rm -f -- "$socket_file" "$service_file"
  systemctl daemon-reload
fi' EXIT
trap 'exit 1' HUP INT TERM

cat > "$socket_file" <<EOF
$marker
[Unit]
Description=Listen on the Docker host gateway for CodeR
[Socket]
ListenStream=$gateway:7890
FreeBind=yes
[Install]
WantedBy=sockets.target
EOF
cat > "$service_file" <<EOF
$marker
[Unit]
Description=Forward the Docker host gateway to the local proxy
[Service]
ExecStart=$proxy 127.0.0.1:7890
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
EOF
systemctl daemon-reload
systemctl enable --now "$unit.socket"
gateway_reachable
printf '已启用 Docker 网桥代理转发：%s:7890 → 127.0.0.1:7890\n' "$gateway"
