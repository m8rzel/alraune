#!/bin/sh
# Forced command for the CI key on crew (authorized_keys: restrict,command="/opt/alraune-cloud/deploy.sh").
# Only accepts an image tag main-<sha>; ghcr credentials (user, token) come line by line via stdin and are not kept.
set -eu
tag="${SSH_ORIGINAL_COMMAND:-}"
if ! printf '%s' "$tag" | grep -Eq '^main-[0-9a-f]{40}$'; then
  echo "deploy: invalid tag" >&2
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
# clean up old sync images (crew has little disk space)
docker image ls ghcr.io/m8rzel/alraune-sync --format '{{.Tag}}' | grep -v -e "^$tag\$" -e '^latest$' \
  | xargs -r -I{} docker image rm "ghcr.io/m8rzel/alraune-sync:{}" >/dev/null 2>&1 || true
echo "deploy: $tag running"
