#!/usr/bin/env sh
set -eu
source_dir=$(cd "$(dirname "$0")/../.." && pwd -P)
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
mkdir "$temporary/bin" "$temporary/units" "$temporary/systemd" "$temporary/deployment"
cd "$temporary/deployment"

# 将宿主机路径和 UID 安装模拟在临时目录中，避免修改真实服务。
sed -e "s|/etc/coder-docker-uninstall|$temporary/state|g" \
  -e "s|/etc/systemd/system|$temporary/units|g" \
  -e "s|/run/systemd/system|$temporary/systemd|g" \
  -e 's/ install -d -m 0700 / mkdir -p /g' \
  -e 's/ install -m 07[0-9][0-9] / cp /g' \
  -e 's/ install -o 1000 -g 1000 -m 0600 / cp /g' \
  -e 's/ install -m 0644 / cp /g' "$source_dir/docker/uninstall-host.sh" > uninstall-host.sh
cat > "$temporary/bin/id" <<'MOCK'
#!/usr/bin/env sh
printf '0\n'
MOCK
cat > "$temporary/bin/systemctl" <<'MOCK'
#!/usr/bin/env sh
printf '%s\n' "$*" >> "$UNINSTALL_TEST_LOG"
MOCK
chmod 755 "$temporary/bin/id" "$temporary/bin/systemctl"
PATH="$temporary/bin:$PATH"
UNINSTALL_TEST_LOG="$temporary/systemd.log"
export PATH UNINSTALL_TEST_LOG
cat > uninstall.sh <<'MOCK'
#!/usr/bin/env sh
set -eu
read -r answer
test "$answer" = UNINSTALL
test "$CODER_UNINSTALL_DIRECTORY" = "$(pwd -P)"
printf '%s\n' "$*" >> "$UNINSTALL_TEST_LOG"
test "${FAIL_UNINSTALL:-0}" = 0
MOCK

bridge=$(sh uninstall-host.sh setup "$(pwd -P)")
state=$(dirname "$bridge")
grep -Fq "PathChanged=$bridge/request" "$temporary/units/"*.path
grep -Fq "ExecStart=/bin/sh $state/host.sh run $state" "$temporary/units/"*.service
test ! -s "$bridge/request"
grep -Fxq idle "$bridge/status"

printf '100\ninvalid' > "$bridge/request"
sh "$state/host.sh" run "$state"
if grep -Fxq -- '--program' "$UNINSTALL_TEST_LOG"; then exit 1; fi
printf '101' > "$bridge/request"
if FAIL_UNINSTALL=1 sh "$state/host.sh" run "$state"; then exit 1; fi
grep -Fxq -- '--program --projects' "$UNINSTALL_TEST_LOG"
grep -Fxq failed "$bridge/status"
test ! -s "$bridge/request"

printf '010' > "$bridge/request"
sh "$state/host.sh" run "$state"
grep -Fxq -- '--configuration' "$UNINSTALL_TEST_LOG"

sh uninstall-host.sh remove "$(pwd -P)"
test ! -d "$state"
printf 'Docker web uninstall: installation, request selection, rejection, retry and cleanup passed\n'
