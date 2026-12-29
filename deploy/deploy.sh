#!/usr/bin/env bash
# Deploy (or roll back) from the laptop: deploy.sh [--dev] <ssh-target> [api-sha|-] [web-sha|-]
# --dev is the stand dev.bookedup.live: its own folder and compose project, no backups, any branch's images.
# An omitted sha or "-" keeps the image the server runs now. DRY_RUN=1 prints the rsync and the remote script.
# Release builds any branch, so this script is what takes only commits of main to production.
set -euo pipefail
cd "$(dirname "$0")"

stand=prod
dir=/opt/bookedup
if [ "${1:-}" = --dev ]; then
  stand=dev
  dir=/opt/bookedup-dev
  shift
fi

if [ $# -lt 1 ] || [ $# -gt 3 ]; then
  echo "usage: $0 [--dev] <ssh-target> [api-sha|-] [web-sha|-]" >&2
  exit 1
fi
target=$1
api_sha=${2:--}
web_sha=${3:--}
case "$target$api_sha$web_sha" in
  *[!A-Za-z0-9@._:-]*)
    echo "unexpected characters in the arguments" >&2
    exit 1
    ;;
esac

released() { # <sha> <column of releases.log: 2 api, 3 web> -> production has run it
  # shellcheck disable=SC2029 # $dir is meant to expand here
  ssh "$target" cat "$dir/releases.log" 2>/dev/null |
    awk -v sha="$1" -v col="$2" '$col == sha { found = 1 } END { exit !found }'
}
require_main() { # <repo> <sha|-> <column of releases.log>
  [ "$2" = - ] && return 0
  local status
  # "behind" is an older commit of main (a rollback); anything else, or no answer, is refused
  status=$(curl -fsS --max-time 30 "https://api.github.com/repos/Fedos2589/$1/compare/main...$2" | jq -r .status) ||
    status=unknown
  case "$status" in
    identical | behind) ;;
    *)
      # it passed this check when it was deployed: a rollback must not depend on GitHub
      released "$2" "$3" && return 0
      echo "refused: $2 is not a commit of main in $1 (compare status: $status), nor in releases.log" >&2
      exit 1
      ;;
  esac
}
if [ "$stand" = prod ]; then
  require_main BookedUp-back "$api_sha" 2
  require_main BookedUp-front "$web_sha" 3
fi

names=(compose.yml Caddyfile .env.example api.env.example)
if [ "$stand" = dev ]; then
  names+=(compose.dev.yml Caddyfile.dev)
else
  names+=(backup.sh restore-check.sh offsite-check.sh)
fi
files=()
for f in "${names[@]}"; do
  [ -e "$f" ] && files+=("$f")
done

# Runs on the server before anything is copied, so a refusal leaves the stand's folder as it was.
check_script() {
  cat <<'CHECK'
main() {
set -euo pipefail
CHECK
  echo "cd $dir"
  cat <<'CHECK'
if [ ! -f .env ] || [ ! -f api.env ]; then
  echo "create $PWD/.env and api.env from the examples first" >&2
  exit 1
fi
# shellcheck source=/dev/null
. ./.env
CHECK
  if [ "$stand" = dev ]; then
    cat <<'CHECK'
paddle=sandbox
[[ ${DOMAIN:-} == dev.* ]] || { echo "refused: DOMAIN in $PWD/.env must start with dev." >&2; exit 1; }
CHECK
  else
    cat <<'CHECK'
paddle=production
[[ -n ${DOMAIN:-} && $DOMAIN != dev.* ]] || { echo "refused: DOMAIN in $PWD/.env is empty or the dev stand's" >&2; exit 1; }
CHECK
  fi
  cat <<'CHECK'
# each stand takes only its own Paddle account (or none); every such line counts, and no value is printed
while IFS= read -r line; do
  [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?PADDLE_ENVIRONMENT[[:space:]]*([=:](.*))?$ ]] || continue
  value=${BASH_REMATCH[3]%%#*}
  value=${value//[[:space:]\"\']/}
  [ "$value" = "$paddle" ] || {
    echo "refused: PADDLE_ENVIRONMENT in $PWD/api.env must be $paddle or absent on this stand" >&2
    exit 1
  }
done < <(cat api.env; echo)
}
main "$@" </dev/null
CHECK
}

remote_script() {
  # Everything is one function called with stdin closed: bash reads a script from the pipe line by line, and
  # `docker compose exec/run` would otherwise swallow the rest of it and the deploy would stop with exit 0.
  cat <<'REMOTE'
main() {
set -Eeuo pipefail
umask 077
REMOTE
  echo "cd $dir"
  cat <<'REMOTE'
api_sha=$1
web_sha=$2
dump=none

previous() { tail -n 1 releases.log; }
failed() {
  echo "DEPLOY FAILED. .env still names the release that ran before (compose.yml and Caddyfile are already the new ones)." >&2
  if [ -s releases.log ]; then
    echo "roll back with: deploy/deploy.sh $flag<target> $(previous | cut -d' ' -f2-)   (last releases.log line: $(previous))" >&2
  fi
  echo "Migrations are not rolled back: if the old code can't read the new schema, restore the dump taken by this deploy: $dump" >&2
}

# shellcheck source=/dev/null
set -a
. ./.env
set +a

REMOTE
  if [ "$stand" = dev ]; then
    cat <<'REMOTE'
# whatever .env says: compose.yml alone is production's project
export COMPOSE_PROJECT_NAME=bookedup-dev COMPOSE_FILE=compose.yml:compose.dev.yml
flag='--dev '
caddyfile=Caddyfile.dev
REMOTE
  else
    cat <<'REMOTE'
flag=
caddyfile=Caddyfile
REMOTE
  fi
  cat <<'REMOTE'

current_sha() { # <image variable value> -> the tag, empty if unset
  [ -n "${1:-}" ] && echo "${1##*:}" || true
}
[ "$api_sha" = - ] && api_sha=$(current_sha "${API_IMAGE:-}")
[ "$web_sha" = - ] && web_sha=$(current_sha "${WEB_IMAGE:-}")
if [ -z "$api_sha" ] || [ -z "$web_sha" ]; then
  echo "first deploy: name both shas (api and web)" >&2
  exit 1
fi
new_api=ghcr.io/fedos2589/bookedup-api:$api_sha
new_web=ghcr.io/fedos2589/bookedup-web:$web_sha
echo "api: $new_api"
echo "web: $new_web"

for image in "$new_api" "$new_web"; do
  docker manifest inspect "$image" >/dev/null 2>&1 || {
    echo "no image for ${image##*:}: run Release on that commit first" >&2
    exit 1
  }
done

trap failed ERR
REMOTE
  if [ "$stand" = prod ]; then
    cat <<'REMOTE'
if [ -n "$(docker compose ps -q --status running postgres 2>/dev/null)" ]; then
  # the restore point is the local dump: a B2 outage must not block a deploy (it still pings /fail)
  dump=$(OFFSITE=optional ./backup.sh </dev/null | tail -n 1)
  echo "restore point: $dump"
fi
REMOTE
  fi
  cat <<'REMOTE'

# the shell's variables win over .env: .env is rewritten only after the health check
export API_IMAGE=$new_api WEB_IMAGE=$new_web
docker compose pull
# shared by the two stands: production's Caddy reaches dev's over it
docker network inspect edge >/dev/null 2>&1 || docker network create edge >/dev/null
docker compose up -d postgres redis
docker compose run --rm api npx prisma migrate deploy
docker compose up -d --remove-orphans --wait --wait-timeout 90
# rsync replaces the file, and a container that was not recreated keeps the old one mounted
if ! docker compose exec -T web cat /etc/caddy/Caddyfile | cmp -s - "$caddyfile"; then
  docker compose up -d --no-deps --force-recreate --wait --wait-timeout 90 web
fi

# the first deploy waits longer: Caddy is still getting its certificate
tries=45
[ -f releases.log ] || tries=150
healthy=false
for _ in $(seq 1 "$tries"); do
  if curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1; then
    healthy=true
    break
  fi
  sleep 2
done
$healthy || {
  echo "no healthy answer from https://$DOMAIN/api/health in $((tries * 2)) s" >&2
  false
}

grep -v -e '^API_IMAGE=' -e '^WEB_IMAGE=' .env >.env.new || true
printf 'API_IMAGE=%s\nWEB_IMAGE=%s\n' "$new_api" "$new_web" >>.env.new
chmod 600 .env.new
mv .env.new .env
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $api_sha $web_sha" >>releases.log
trap - ERR
# every release is a tagged image, which a plain prune keeps; old ones go after a week (a running one never does)
docker image prune -af --filter until=168h >/dev/null || true
echo "deployed: $api_sha $web_sha"
}
main "$@" </dev/null
REMOTE
}

if [ "${DRY_RUN:-}" = 1 ]; then
  echo "+ ssh $target bash -s <<'CHECK'"
  check_script
  echo "CHECK"
  echo "+ rsync ${files[*]} $target:$dir/"
  echo "+ ssh $target bash -s -- $api_sha $web_sha <<'REMOTE'"
  remote_script
  echo "REMOTE"
  exit 0
fi

check_script | ssh "$target" bash -s
rsync -az "${files[@]}" "$target:$dir/"
remote_script | ssh "$target" bash -s -- "$api_sha" "$web_sha"
