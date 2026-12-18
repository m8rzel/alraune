#!/usr/bin/env bash
# Alraune Cloud lokal starten: legt beim ersten Mal deploy/.env.cloud mit Zufalls-Geheimnissen an, baut und startet.
# Aufruf im Ordner server/:  deploy/cloud-up.sh   (weitere Argumente gehen an „docker compose up“)
# Stoppen: docker compose -f deploy/compose.cloud.yml --env-file deploy/.env.cloud down   (mit -v: Daten löschen)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# ALRAUNE_CLOUD_ENV: andere Datei für Geheimnisse und Einstellungen (z. B. für einen zweiten Stand mit anderen Ports)
env_file="${ALRAUNE_CLOUD_ENV:-$here/.env.cloud}"
if [ ! -f "$env_file" ]; then
  rnd() { openssl rand -hex 24; }
  umask 077
  cat > "$env_file" <<ENV
# erzeugt von cloud-up.sh – nicht einchecken
POSTGRES_PASSWORD=$(rnd)
MINIO_ROOT_PASSWORD=$(rnd)
AUTH_PEPPER=$(openssl rand -hex 32)
BILLING_MOCK_SECRET=$(rnd)
ENV
  echo "$env_file angelegt"
fi
docker compose -f "$here/compose.cloud.yml" --env-file "$env_file" up -d --build --wait "$@"
port=$(grep -E '^HTTPS_PORT=' "$env_file" | cut -d= -f2 || true)
mail=$(grep -E '^MAILPIT_PORT=' "$env_file" | cut -d= -f2 || true)
echo "Alraune Cloud läuft: https://localhost:${port:-8443}/konto  ·  Mails: http://127.0.0.1:${mail:-8025}"
