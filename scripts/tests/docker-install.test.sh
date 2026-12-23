#!/usr/bin/env sh
set -eu
temporary=$(mktemp -d /tmp/coder-install-test-XXXXXXXX)
trap 'rm -rf "$temporary"' EXIT
cp "${1:-/source/install.sh}" "$temporary/install.sh"
cp "$(dirname "${1:-/source/install.sh}")/compose.yaml" "$temporary/compose.yaml"
cd "$temporary"
mkdir bin
cat > bin/docker <<'MOCK'
#!/usr/bin/env sh
case "$*" in
  'version --format {{.Server.Os}}/{{.Server.Arch}}') printf 'linux/amd64\n' ;;
  'compose exec -T coder coder token') printf 'test-token\n' ;;
  'compose --env-file '*)
    name=$(sed -n 's/^CODER_APPLICATION_VOLUME=//p' "$3")
    printf 'name: coder\nvolumes:\n  configuration:\n    name: coder_configuration\n  program:\n    name: %s\n    external: true\n  projects:\n    name: coder_projects\n' "${name:-coder_application}"
    ;;
  'volume inspect '*)
    test -f "volume-$3"
    ;;
  'volume create --label io.coder.deployment='*' --label io.coder.volume=program '*)
    test ! -e "volume-$7"
    touch "volume-$7"
    printf '%s\n' "$7" >> volume-creations.log
    ;;
  'run --rm --pull never --network none --user 0 '*)
    if [ "${FAIL_PROJECT_INIT:-0}" = 1 ]; then exit 7; fi
    printf 'initialized\n' >> project-init.log
    ;;
  'compose up '*)
    if [ -n "${CODER_PORT:-}" ]; then exit 9; fi
    if [ "${FAIL_RESET:-0}" = 1 ] && grep -Fxq 'CODER_IMAGE=coder/server:broken' .env; then exit 8; fi
    if [ "${FAIL_MOUNT:-0}" = 1 ] && grep -Fq '/new projects' .env; then exit 7; fi
    ;;
esac
MOCK
chmod 755 bin/docker
PATH="$temporary/bin:$PATH"
export PATH
printf 'coder/server:test\n' > coder-image.txt
printf 'linux/amd64\n' > coder-platform.txt
printf 'test-only-image' > images.tar
sha256sum images.tar > images.tar.sha256
if FAIL_PROJECT_INIT=1 sh install.sh >/dev/null 2>&1; then exit 1; fi
test ! -e projects
test ! -e .env
sh install.sh --port 19006 >/dev/null
grep -Fxq 'CODER_PORT=19006' .env
grep -Fxq "CODER_HOST_PROJECTS='$(pwd -P)/projects'" .env
test -d projects
grep -Fxq coder_application volume-creations.log
sh install.sh >/dev/null
grep -Fxq 'CODER_PORT=19006' .env
test "$(wc -l < project-init.log | tr -d ' ')" = 1
CODER_PORT=12000 sh install.sh --port 20000 >/dev/null
grep -Fxq 'CODER_PORT=20000' .env
for port in 0 65536 invalid 999999999999999999999; do
  if sh install.sh --port "$port" >/dev/null 2>&1; then exit 1; fi
  grep -Fxq 'CODER_PORT=20000' .env
done
cat > host-proxy.sh <<'MOCK'
#!/usr/bin/env sh
test "$1" = setup
sed -n 's/^CODER_IMAGE=//p' .env >> proxy-setup.log
test "${FAIL_PROXY:-0}" = 0
MOCK
printf 'coder/server:next\n' > coder-image.txt
FAIL_PROXY=1 sh install.sh --reset-program >/dev/null 2>proxy-error.log
grep -Fxq 'coder/server:next' proxy-setup.log
grep -Fq '无法启用 Docker 网桥代理转发' proxy-error.log
grep -Fxq 'CODER_IMAGE=coder/server:next' .env
grep -Eq '^CODER_APPLICATION_VOLUME=coder_application_[a-zA-Z0-9]+$' .env
next_volume=$(sed -n 's/^CODER_APPLICATION_VOLUME=//p' .env)
grep -Fxq "$next_volume" volume-creations.log
test -f volume-coder_application
cp .env saved-env
printf 'coder/server:broken\n' > coder-image.txt
if FAIL_RESET=1 sh install.sh --reset-program >/dev/null 2>&1; then exit 1; fi
cmp saved-env .env
test "$(wc -l < proxy-setup.log | tr -d ' ')" = 1
sed '/^CODER_HOST_PROJECTS=/d' saved-env > .env
printf "CODER_HOST_PROJECTS='/srv/existing projects'\n" >> .env
sh install.sh >/dev/null
grep -Fxq "CODER_HOST_PROJECTS='/srv/existing projects'" .env
test "$(grep -c '^CODER_HOST_PROJECTS=' .env)" = 1
cp .env saved-project-env
mkdir 'new projects'
if FAIL_MOUNT=1 sh install.sh --projects-dir "$(pwd -P)/new projects" >/dev/null 2>&1; then exit 1; fi
cmp saved-project-env .env
sh install.sh --projects-dir "$(pwd -P)/new projects" >/dev/null
grep -Fxq "CODER_HOST_PROJECTS='$(pwd -P)/new projects'" .env
test "$(grep -c '^CODER_HOST_PROJECTS=' .env)" = 1
test "$(wc -l < project-init.log | tr -d ' ')" = 1
printf 'Docker install: persistent port, project initialization and replacement, program reset and rollback passed\n'
