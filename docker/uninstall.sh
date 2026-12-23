#!/usr/bin/env sh
set -eu
cd -P "${CODER_UNINSTALL_DIRECTORY:-$(dirname "$0")}"
directory=$(pwd -P)
id=$(printf '%s' "$directory" | sha256sum | cut -d ' ' -f 1)

# 仅删除用户在卸载页选中的卷，空参数保留全部数据。
program=false
configuration=false
projects=false
for option in "$@"; do
  case "$option" in
    --program) program=true ;;
    --configuration) configuration=true ;;
    --projects) projects=true ;;
    *) printf '用法：sh uninstall.sh [--program] [--configuration] [--projects]\n' >&2; exit 2 ;;
  esac
done

if [ ! -f .env ] || [ ! -f compose.yaml ]; then
  printf '请在已有的 CodeR Docker 部署目录中运行卸载脚本。\n' >&2
  exit 1
fi

if command -v flock >/dev/null 2>&1; then
  exec 9>.coder-deploy.lock
  if ! flock -n 9; then
    printf '部署操作正在运行，请完成后再卸载。\n' >&2
    exit 1
  fi
fi

unset CODER_IMAGE CODER_BIND CODER_PORT CODER_APPLICATION_VOLUME CODER_HOST_PROJECTS COMPOSE_PROJECT_NAME

# 所有 Compose 操作都使用发布包中的 Compose 文件和环境配置。
compose() {
  docker compose --env-file .env -f compose.yaml "$@"
}

resolved=$(compose config)
project=$(printf '%s\n' "$resolved" | sed -n 's/^name: //p')
services=$(compose config --services)
if ! printf '%s\n' "$project" | grep -Eq '^[a-z0-9][a-z0-9_-]*$' || [ "$services" != coder ]; then
  printf 'Compose 项目与 CodeR 的部署结构不匹配，卸载已取消。\n' >&2
  exit 1
fi

# 参数为配置、发布包或正在运行的容器所使用的镜像标签。
is_coder_image() {
  case "$1" in
    coder/server:?*)
      case "${1#coder/server:}" in
        *[!A-Za-z0-9_.-]*) return 1 ;;
        *) return 0 ;;
      esac
      ;;
    *) return 1 ;;
  esac
}

image=$(compose config --images)
if ! is_coder_image "$image"; then
  printf '部署配置中的 CodeR 镜像标识无效，卸载已取消。\n' >&2
  exit 1
fi
project_label="label=com.docker.compose.project=$project"
containers=$(docker ps -aq --filter "$project_label")
images=$image
if [ -f coder-image.txt ]; then
  bundle_image=$(cat coder-image.txt)
  if is_coder_image "$bundle_image"; then
    images="$images
$bundle_image"
  fi
fi

# 同名 Compose 项目必须属于当前部署目录，镜像以实际使用过的标签为准。
for container in $containers; do
  owner=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
  service=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$container")
  if [ "$owner" != "$directory" ] || [ "$service" != coder ]; then
    printf '发现另一个同名 Compose 部署，卸载已取消：%s\n' "$container" >&2
    exit 1
  fi
  running_image=$(docker inspect --format '{{.Config.Image}}' "$container")
  if is_coder_image "$running_image"; then
    images="$images
$running_image"
  fi
done

# 参数为 Compose 卷键；项目和卷键标签也覆盖升级后保留的旧程序卷。
volumes_for() {
  docker volume ls --quiet --filter "$project_label" --filter "label=com.docker.compose.volume=$1"
}

volumes=
if [ "$program" = true ]; then
  current_program_volumes=$(docker volume ls --quiet --filter "label=io.coder.deployment=$id" --filter 'label=io.coder.volume=program')
  volumes="$volumes $(volumes_for application) $current_program_volumes"
fi
if [ "$configuration" = true ]; then
  volumes="$volumes $(volumes_for configuration)"
fi
if [ "$projects" = true ]; then
  volumes="$volumes $(volumes_for projects)"
fi

printf 'CodeR 部署目录：%s\n' "$directory"
printf '将移除 Compose 项目 %s 的容器、网络和未被占用的安装镜像。\n' "$project"
printf '%s\n' "$images" | sort -u | sed 's/^/  /'
if [ -n "$(printf '%s' "$volumes" | tr -d '[:space:]')" ]; then
  printf '将永久删除的卷：\n'
  for volume in $volumes; do
    printf '  %s\n' "$volume"
  done
else
  printf '没有卷会被删除。\n'
fi
printf '服务器上直接挂载的项目目录会保留。\n'
printf '输入 UNINSTALL 确认卸载：'
if ! IFS= read -r confirmation || [ "$confirmation" != UNINSTALL ]; then
  printf '已取消卸载。\n'
  exit 1
fi

compose down
if [ -f host-proxy.sh ] && ! sh host-proxy.sh remove; then
  printf '无法移除 Docker 网桥代理转发，请检查 coder-host-proxy.socket。\n' >&2
fi
for volume in $volumes; do
  docker volume rm "$volume"
done

available_images=$(docker image ls --format '{{.Repository}}:{{.Tag}}' coder/server)
for tag in $(printf '%s\n' "$images" | sort -u); do
  if printf '%s\n' "$available_images" | grep -Fxq "$tag"; then
    references=$(docker ps -aq --filter "ancestor=$tag")
    if [ -n "$references" ]; then
      printf '镜像仍被其他容器使用，已保留：%s\n' "$tag"
    else
      docker image rm "$tag"
    fi
  fi
done
rm -f -- images.tar images.tar.sha256 coder-image.txt coder-platform.txt

helper="/etc/coder-docker-uninstall/$id/host.sh"
if [ -f "$helper" ]; then
  sh "$helper" remove "$directory"
fi

if [ "$program" = true ] && [ "$configuration" = true ] && [ "$projects" = true ]; then
  rm -f -- .env compose.yaml install.sh README.md uninstall.sh uninstall-host.sh host-proxy.sh .coder-deploy.lock
  printf 'CodeR 已卸载，所选卷和部署文件已清理。\n'
else
  printf 'CodeR 已卸载，保留未勾选的卷和部署配置，可继续用于重装。\n'
fi
