#!/usr/bin/env sh
set -eu
umask 077

action=$1
deployment=$(cd -P "$2" && pwd -P)
id=$(printf '%s' "$deployment" | sha256sum | cut -d ' ' -f 1)
state="/etc/coder-docker-uninstall/$id"
unit="coder-docker-uninstall-$id"
units=/etc/systemd/system

# 将宿主机入口限制在可信目录。容器只获得请求和状态文件。
case "$action" in
  setup)
    [ "$(id -u)" -eq 0 ] && [ -d /run/systemd/system ] || exit 1
    install -d -m 0700 "$state"
    install -d -m 0700 "$state/bridge"
    install -m 0700 "$deployment/uninstall-host.sh" "$state/host.sh"
    install -m 0700 "$deployment/uninstall.sh" "$state/uninstall.sh"
    printf '%s\n' "$deployment" > "$state/deployment"
    if [ ! -f "$state/bridge/request" ]; then
      install -o 1000 -g 1000 -m 0600 /dev/null "$state/bridge/request"
    fi
    if [ ! -f "$state/bridge/status" ]; then
      install -m 0644 /dev/null "$state/bridge/status"
      printf 'idle\n' > "$state/bridge/status"
    fi
    cat > "$units/$unit.path" <<EOF
[Unit]
Description=Watch for CodeR Docker uninstall requests
[Path]
PathChanged=$state/bridge/request
[Install]
WantedBy=multi-user.target
EOF
    cat > "$units/$unit.service" <<EOF
[Unit]
Description=Uninstall this CodeR Docker deployment
[Service]
Type=oneshot
ExecStart=/bin/sh $state/host.sh run $state
EOF
    systemctl daemon-reload >&2
    systemctl enable --now "$unit.path" >&2
    printf '%s\n' "$state/bridge"
    ;;
  remove)
    if [ -f "$units/$unit.path" ]; then
      systemctl disable --now "$unit.path"
      rm -f -- "$units/$unit.path" "$units/$unit.service"
      systemctl daemon-reload
    fi
    if [ -d "$state" ]; then
      rm -f -- "$state/bridge/request" "$state/bridge/status" \
        "$state/deployment" "$state/host.sh" "$state/uninstall.sh"
      rmdir -- "$state/bridge" "$state"
    fi
    ;;
  run)
    # 运行参数只能是 systemd 生成的可信目录，真实部署目录由安装时登记。
    state=$deployment
    deployment=$(cat "$state/deployment")
    [ "$(stat -c %s "$state/bridge/request")" -eq 3 ] || exit 0
    choices=$(head -c 3 "$state/bridge/request")
    case "$choices" in
      [01][01][01]) ;;
      *) exit 0 ;;
    esac
    printf 'running\n' > "$state/bridge/status"
    set --
    case "$choices" in 1??) set -- "$@" --program ;; esac
    case "$choices" in ?1?) set -- "$@" --configuration ;; esac
    case "$choices" in ??1) set -- "$@" --projects ;; esac

    # 留出网页收到已接受响应的时间，卸载由宿主机独立完成。
    sleep 2
    if printf 'UNINSTALL\n' | CODER_UNINSTALL_DIRECTORY="$deployment" sh "$state/uninstall.sh" "$@"; then
      exit 0
    fi
    : > "$state/bridge/request"
    printf 'failed\n' > "$state/bridge/status"
    exit 1
    ;;
  *) exit 2 ;;
esac
