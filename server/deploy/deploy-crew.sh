#!/bin/sh
# Forced command für den CI-Schlüssel auf crew (authorized_keys: restrict,command="/opt/alraune-cloud/deploy.sh").
# Nimmt nur einen Image-Tag main-<sha> an; ghcr-Zugang (Nutzer, Token) kommt zeilenweise über stdin und bleibt nicht liegen.
set -eu
tag="${SSH_ORIGINAL_COMMAND:-}"
if ! printf '%s' "$tag" | grep -Eq '^main-[0-9a-f]{40}$'; then
  echo "deploy: ungültiger Tag" >&2
  exit 1
fi
read -r user
read -r token
cd /opt/alraune-cloud
export DOCKER_CONFIG="$(mktemp -d)"
trap 'rm -rf "$DOCKER_CONFIG"' EXIT
printf '%s' "$token" | docker login ghcr.io -u "$user" --password-stdin >/dev/null
dc() { SYNC_TAG="$tag" docker compose -f compose.cloud.yml -f compose.crew.yml --env-file .env.cloud "$@"; }
dc pull sync
dc up -d --wait
echo "$tag" > .deployed
# alte Sync-Images aufräumen (crew hat wenig Platz)
docker image ls ghcr.io/m8rzel/alraune-sync --format '{{.Tag}}' | grep -v -e "^$tag\$" -e '^latest$' \
  | xargs -r -I{} docker image rm "ghcr.io/m8rzel/alraune-sync:{}" >/dev/null 2>&1 || true
echo "deploy: $tag läuft"
