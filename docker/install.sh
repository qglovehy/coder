#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
umask 077
configured_port=${CODER_PORT:-}
projects_override=false
configured_projects=
reset_program=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --port)
      [ "$#" -ge 2 ] || { printf '缺少端口：sh install.sh --port 19006\n' >&2; exit 2; }
      configured_port=$2
      shift 2
      ;;
    --projects-dir)
      [ "$#" -ge 2 ] || { printf '缺少服务器项目目录\n' >&2; exit 2; }
      configured_projects=$2
      projects_override=true
      shift 2
      ;;
    --reset-program)
      reset_program=true
      shift
      ;;
    *) printf '用法：sh install.sh [--port 9006] [--projects-dir /srv/projects] [--reset-program]\n' >&2; exit 2 ;;
  esac
done
if [ -n "$configured_port" ]; then
  case "$configured_port" in *[!0-9]*|??????*) printf '端口必须为 1–65535\n' >&2; exit 2 ;; esac
  [ "$configured_port" -ge 1 ] && [ "$configured_port" -le 65535 ] || { printf '端口必须为 1–65535\n' >&2; exit 2; }
fi
if [ "$projects_override" = true ]; then
  case "$configured_projects" in
    /*) ;;
    *) printf '服务器项目目录必须是绝对路径\n' >&2; exit 2 ;;
  esac
  [ -d "$configured_projects" ] || { printf '服务器项目目录不存在：%s\n' "$configured_projects" >&2; exit 2; }
  configured_projects=$(cd "$configured_projects" && pwd -P)
  case "$configured_projects" in
    /|*:*) printf '请选择可挂载的项目目录\n' >&2; exit 2 ;;
  esac
fi
command -v docker >/dev/null 2>&1 || { printf '请先安装并启动 Docker Engine 和 Compose v2\n' >&2; exit 1; }
docker compose version >/dev/null
image=$(cat coder-image.txt)
platform=$(cat coder-platform.txt)
case "$image" in coder/server:*) ;; *) printf '镜像标识无效\n' >&2; exit 2 ;; esac
case "$image" in *[!a-zA-Z0-9._:/-]*) exit 2 ;; esac
actual=$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')
[ "$platform" = "$actual" ] || { printf '部署包架构 %s 与服务器 %s 不一致\n' "$platform" "$actual" >&2; exit 2; }
sha256sum -c images.tar.sha256
docker load --input images.tar

host_projects=$configured_projects
projects_key='^[[:space:]]*(export[[:space:]]+)?CODER_HOST_PROJECTS[[:space:]]*='
if [ "$projects_override" = false ] && { [ ! -f .env ] || ! grep -Eq "$projects_key" .env; }; then
  host_projects=${CODER_HOST_PROJECTS:-}
  if [ -z "$host_projects" ]; then
    host_projects="$(pwd -P)/projects"
    case "$host_projects" in
      *:*) printf '部署路径含有冒号，无法挂载服务器项目目录。\n' >&2; exit 2 ;;
    esac
    if [ ! -d "$host_projects" ]; then
      mkdir "$host_projects"
      if ! docker run --rm --pull never --network none --user 0 \
        -v "$host_projects:/projects" --entrypoint sh "$image" \
        -c 'chmod 0770 /projects && chown 1000 /projects'; then
        rmdir "$host_projects" 2>/dev/null || true
        printf '无法初始化服务器项目目录权限：%s\n' "$host_projects" >&2
        exit 1
      fi
    fi
  fi
fi

backup=
next=$(mktemp .coder-env-XXXXXXXX)
if [ ! -f .env ]; then
  printf 'CODER_IMAGE=%s\nCODER_BIND=%s\nCODER_PORT=%s\n' "$image" "${CODER_BIND:-0.0.0.0}" "${configured_port:-9006}" > "$next"
else
  awk -v image="$image" -v port="$configured_port" '/^CODER_IMAGE=/{print "CODER_IMAGE=" image; found=1; next} /^CODER_PORT=/{if(port!="") {print "CODER_PORT=" port; portfound=1; next}} {print} END{if(!found)print "CODER_IMAGE=" image; if(port!="" && !portfound)print "CODER_PORT=" port}' .env > "$next"
fi
if [ -n "$host_projects" ]; then
  if [ "$projects_override" = true ]; then
    awk -v key="$projects_key" '$0 !~ key' "$next" > "$next.projects"
    mv "$next.projects" "$next"
    unset CODER_HOST_PROJECTS
  fi
  escaped_projects=$(printf '%s' "$host_projects" | sed "s/'/\\\\'/g")
  printf "CODER_HOST_PROJECTS='%s'\n" "$escaped_projects" >> "$next"
fi
if [ -f .env ] && { [ "$reset_program" = true ] || [ "$projects_override" = true ]; }; then
  backup=$(mktemp .coder-env-backup-XXXXXXXX)
  cp .env "$backup"
fi
if [ "$reset_program" = true ]; then
  awk '!/^CODER_APPLICATION_VOLUME=/' "$next" > "$next.reset"
  printf 'CODER_APPLICATION_VOLUME=coder_application_%s\n' "${next##*-}" >> "$next.reset"
  mv "$next.reset" "$next"
fi
unset CODER_PORT CODER_APPLICATION_VOLUME CODER_UNINSTALL_REQUEST CODER_UNINSTALL_STATUS

# 新版的程序卷由安装器创建，归档保留的卷不会被 Compose 当作同一逻辑卷。
if [ -f compose.yaml ] && grep -Fxq '  program:' compose.yaml; then
  resolved=$(docker compose --env-file "$next" -f compose.yaml config)
  program_volume=$(printf '%s\n' "$resolved" | awk '
    /^[^ ]/ { volumes = ($0 == "volumes:"); program = 0 }
    volumes && /^  [^ ]/ { program = ($0 == "  program:") }
    program && /^    name: / { print $2 }
  ')
  printf '%s\n' "$program_volume" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_.-]*$' || {
    printf '无法识别部署的程序卷，安装已取消。\n' >&2
    exit 1
  }
  if ! docker volume inspect "$program_volume" >/dev/null 2>&1; then
    deployment_id=$(printf '%s' "$(pwd -P)" | sha256sum | cut -d ' ' -f 1)
    docker volume create --label "io.coder.deployment=$deployment_id" --label 'io.coder.volume=program' "$program_volume" >/dev/null
  fi
fi

if [ -f uninstall-host.sh ] && [ -f uninstall.sh ]; then
  if bridge=$(sh uninstall-host.sh setup "$(pwd -P)"); then
    sed '/^CODER_UNINSTALL_REQUEST=/d; /^CODER_UNINSTALL_STATUS=/d' "$next" > "$next.bridge"
    printf 'CODER_UNINSTALL_REQUEST=%s/request\nCODER_UNINSTALL_STATUS=%s/status\n' "$bridge" "$bridge" >> "$next.bridge"
    mv "$next.bridge" "$next"
  else
    printf '当前用户或系统无法启用网页卸载，仍可使用宿主机的 uninstall.sh。\n' >&2
  fi
fi
mv "$next" .env
if docker compose up --detach --wait --wait-timeout 180 --pull never; then
  if [ -n "$backup" ]; then
    rm "$backup"
  fi
elif [ -n "$backup" ]; then
  printf '启动失败，正在恢复原部署配置。\n' >&2
  mv "$backup" .env
  docker compose up --detach --wait --wait-timeout 180 --pull never
  exit 1
else
  exit 1
fi
if [ -f host-proxy.sh ] && ! sh host-proxy.sh setup; then
  printf '无法启用 Docker 网桥代理转发，请检查容器能否访问宿主机的 7890 代理。\n' >&2
fi
if [ "${CODER_INSTALL_QUIET:-0}" = 1 ]; then
  exit 0
fi
printf '\nCodeR 已启动，网页映射地址：\n'
docker compose port coder 9006
printf '\n连接口令：\n'
docker compose exec -T coder coder token </dev/null
printf '\n以后可运行 docker compose exec -T coder coder token 查看连接口令。\n'
