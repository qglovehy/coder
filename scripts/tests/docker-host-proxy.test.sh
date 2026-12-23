#!/usr/bin/env sh
set -eu
source_dir=$(cd "$(dirname "$0")/../.." && pwd -P)
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
cd "$temporary"
mkdir bin units systemd
sed -e 's|/etc/systemd/system|./units|g' \
  -e 's|/run/systemd/system|./systemd|g' \
  -e 's|/run/coder-host-proxy.lock|./proxy.lock|g' \
  -e 's|/usr/lib/systemd/systemd-socket-proxyd /lib/systemd/systemd-socket-proxyd|./bin/proxyd|g' \
  "$source_dir/docker/host-proxy.sh" > host-proxy.sh
export PATH="$temporary/bin:$PATH"

cat > bin/docker <<'MOCK'
#!/usr/bin/env sh
case "$*" in
  'compose exec -T coder sh -c '*) test "${DEFAULT_PROXY:-1}" = 1 ;;
  'compose exec -T coder node -e '*)
    test "${ALREADY_REACHABLE:-0}" = 1 ||
      { test -f socket-active && test "${BLOCK_FORWARDING:-0}" = 0; }
    ;;
  'compose exec -T coder getent ahostsv4 host.docker.internal')
    printf '%s STREAM host.docker.internal\n' "${GATEWAY:-172.31.3.1}"
    ;;
  'network inspect --format '*)
    printf 'coder-bridge\n'
    ;;
  'ps -a --format {{.Image}} --filter label=com.docker.compose.service=coder')
    printf 'unrelated/coder:latest\n%s\n' "${OTHER_CODER:-}"
    ;;
  *) exit 2 ;;
esac
MOCK
cat > bin/systemctl <<'MOCK'
#!/usr/bin/env sh
printf '%s\n' "$*" >> systemctl.log
case "$1" in
  enable)
    test "${FAIL_ENABLE:-0}" = 0 && touch socket-active
    ;;
  disable) rm -f socket-active ;;
esac
MOCK
cat > bin/ss <<'MOCK'
#!/usr/bin/env sh
if [ "${LOOPBACK_PROXY:-1}" = 1 ]; then
  printf 'LISTEN 0 4096 127.0.0.1:7890 0.0.0.0:*\n'
fi
MOCK
cat > bin/ip <<'MOCK'
#!/usr/bin/env sh
test "$*" = '-o -4 addr show dev coder-bridge scope global' || exit 1
printf '1: coder-bridge inet 172.31.3.1/24 scope global coder-bridge\n'
MOCK
printf '#!/usr/bin/env sh\nprintf "0\\n"\n' > bin/id
printf '#!/usr/bin/env sh\nexit 0\n' > bin/proxyd
chmod 755 bin/*

socket=units/coder-host-proxy.socket
service=units/coder-host-proxy.service

DEFAULT_PROXY=0 sh host-proxy.sh setup
LOOPBACK_PROXY=0 sh host-proxy.sh setup
ALREADY_REACHABLE=1 sh host-proxy.sh setup
if GATEWAY=10.0.0.1 sh host-proxy.sh setup; then exit 1; fi
test ! -e systemctl.log
test ! -e "$socket"

printf 'administrator socket\n' > "$socket"
ALREADY_REACHABLE=1 sh host-proxy.sh setup
if sh host-proxy.sh setup; then exit 1; fi
sh host-proxy.sh remove
grep -Fxq 'administrator socket' "$socket"
test ! -e systemctl.log
rm "$socket"

for failure in FAIL_ENABLE BLOCK_FORWARDING; do
  if env "$failure=1" sh host-proxy.sh setup; then exit 1; fi
  test ! -e "$socket"
  test ! -e "$service"
  test ! -e socket-active
done
: > systemctl.log

sh host-proxy.sh setup
grep -Fxq 'ListenStream=172.31.3.1:7890' "$socket"
grep -Fxq 'FreeBind=yes' "$socket"
grep -Fxq 'ExecStart=./bin/proxyd 127.0.0.1:7890' "$service"
sh host-proxy.sh setup
test "$(grep -c '^enable ' systemctl.log)" = 1
OTHER_CODER=coder/server:other sh host-proxy.sh remove
test -e "$socket"
sh host-proxy.sh remove
test ! -e "$socket"
test ! -e "$service"
test ! -e socket-active
sh host-proxy.sh remove
test "$(grep -c '^disable ' systemctl.log)" = 1
printf 'Docker host proxy: existing configuration, private bind, repeat installs, rollback and shared cleanup passed\n'
