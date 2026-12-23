#!/usr/bin/env sh
set -eu
source_dir=$(cd "$(dirname "$0")/../.." && pwd -P)
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
cd "$temporary"
mkdir bin projects
printf 'project data\n' > projects/keep.txt
cp "$source_dir/docker/uninstall.sh" .
touch compose.yaml .env images.tar images.tar.sha256 coder-image.txt coder-platform.txt README.md install.sh
cat > host-proxy.sh <<'MOCK'
#!/usr/bin/env sh
test "$1" = remove
grep -q 'compose --env-file .env -f compose.yaml down' actions
printf 'removed\n' > proxy-removed
MOCK
cat > bin/docker <<'MOCK'
#!/usr/bin/env sh
set -eu
case "$*" in
  'compose --env-file .env -f compose.yaml config') printf 'name: coder\n' ;;
  'compose --env-file .env -f compose.yaml config --services') printf 'coder\n' ;;
  'compose --env-file .env -f compose.yaml config --images') printf 'coder/server:current\n' ;;
  'ps -aq --filter label=com.docker.compose.project=coder') printf 'container-1\n' ;;
  'inspect --format {{index .Config.Labels "com.docker.compose.project.working_dir"}} container-1')
    printf '%s\n' "${WRONG_DIRECTORY:-$(pwd -P)}"
    ;;
  'inspect --format {{index .Config.Labels "com.docker.compose.service"}} container-1') printf 'coder\n' ;;
  'inspect --format {{.Config.Image}} container-1') printf 'coder/server:current\n' ;;
  'volume ls --quiet --filter label=com.docker.compose.project=coder --filter label=com.docker.compose.volume=application')
    printf 'coder_application\ncoder_application_older\n'
    ;;
  'volume ls --quiet --filter label=io.coder.deployment='*' --filter label=io.coder.volume=program')
    printf 'coder_application_current\n'
    ;;
  'volume ls --quiet --filter label=com.docker.compose.project=coder --filter label=com.docker.compose.volume=configuration')
    printf 'coder_configuration\n'
    ;;
  'volume ls --quiet --filter label=com.docker.compose.project=coder --filter label=com.docker.compose.volume=projects')
    printf 'coder_projects\n'
    ;;
  'image ls --format {{.Repository}}:{{.Tag}} coder/server')
    printf 'coder/server:current\ncoder/server:another-deployment\n'
    ;;
  'ps -aq --filter ancestor=coder/server:current')
    if [ "${SHARED_IMAGE:-0}" = 1 ]; then printf 'another-container\n'; fi
    ;;
  'compose --env-file .env -f compose.yaml down'|'volume rm '*|'image rm '*) printf '%s\n' "$*" >> actions ;;
  *) printf 'unexpected docker invocation: %s\n' "$*" >&2; exit 2 ;;
esac
MOCK
chmod 755 bin/docker
PATH="$temporary/bin:$PATH"
export PATH

if printf 'cancel\n' | sh uninstall.sh --program >/dev/null; then exit 1; fi
test ! -e actions
test ! -e proxy-removed
if printf 'UNINSTALL\n' | WRONG_DIRECTORY=/another/coder sh uninstall.sh --program >/dev/null 2>&1; then exit 1; fi
test ! -e actions

printf 'UNINSTALL\n' | SHARED_IMAGE=1 sh uninstall.sh >/dev/null
test "$(wc -l < actions | tr -d ' ')" = 1
grep -Fxq removed proxy-removed
test -f .env
test -f uninstall.sh
test -f projects/keep.txt
: > actions

printf 'UNINSTALL\n' | sh uninstall.sh --program --projects >/dev/null
grep -Fxq 'volume rm coder_application' actions
grep -Fxq 'volume rm coder_application_older' actions
grep -Fxq 'volume rm coder_application_current' actions
grep -Fxq 'volume rm coder_projects' actions
if grep -Fq 'coder_configuration' actions; then exit 1; fi
grep -Fxq 'image rm coder/server:current' actions
if grep -Fq 'another-deployment' actions; then exit 1; fi
test -f .env
test -f uninstall.sh
test ! -e images.tar
: > actions

printf 'UNINSTALL\n' | sh uninstall.sh --configuration >/dev/null
grep -Fxq 'volume rm coder_configuration' actions
if grep -Eq 'volume rm coder_(application|projects)' actions; then exit 1; fi
test -f .env
: > actions

printf 'UNINSTALL\n' | sh uninstall.sh --program --configuration --projects >/dev/null
grep -Fxq 'volume rm coder_configuration' actions
test ! -e .env
test ! -e compose.yaml
test ! -e uninstall.sh
test ! -e host-proxy.sh
test -f projects/keep.txt
printf 'Docker uninstall: cancelled, shared image, selected volumes and full cleanup passed\n'
