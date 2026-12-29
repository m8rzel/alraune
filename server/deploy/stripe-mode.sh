#!/usr/bin/env bash
# Switches Alraune Cloud between Stripe live and test mode: ./stripe-mode.sh live|test [--forget-subscriptions]
# (values from stripe-setup.sh).
# Backs up .env.cloud, takes over the values of .env.stripe-<mode>, restarts only the sync service with the deployed image.
# Customers and subscriptions exist only in the mode they were bought in. If the database still has some from the other mode,
# the switch stops; with --forget-subscriptions it dumps the database to backups/ and removes them together with their
# invoices and events (these accounts are then on free and can subscribe again). Never do that with paying customers.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mode="${1:-}"
case "$mode" in test | live) ;; *) echo "usage: $0 test|live [--forget-subscriptions]" >&2; exit 1 ;; esac
forget="${2:-}"
case "$forget" in '' | --forget-subscriptions) ;; *) echo "unknown option $forget" >&2; exit 1 ;; esac
src=".env.stripe-$mode"
vars='BILLING_PROVIDER BILLING_MOCK_UNSAFE STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_LIVE STRIPE_PORTAL_CONFIGURATION STRIPE_PORTAL_CONFIGURATION_SEATS TIERS_JSON'
for v in $vars STRIPE_WEBHOOK_ID; do grep -q "^$v=." "$src" || { echo "$v is missing in $src – run stripe-setup.sh $mode first" >&2; exit 1; }; done
grep -q 'STRIPE_PORTAL_CONFIGURATION_SEATS' compose.cloud.yml || { echo "compose.cloud.yml is outdated (does not pass on the Stripe variables)" >&2; exit 1; }

# without the test values there would be no way back
[ "$mode" = test ] || [ -s .env.stripe-test ] || { echo ".env.stripe-test is missing – run stripe-setup.sh test first" >&2; exit 1; }
dc() { SYNC_TAG="$(cat .deployed)" docker compose -f compose.cloud.yml -f compose.crew.yml --env-file .env.cloud "$@"; }
# an older image would use the default portal of the shared account and take over foreign events
dc run --rm --no-deps -T --entrypoint grep sync -q STRIPE_PORTAL_CONFIGURATION_SEATS dist/server.js || { echo "The deployed image is too old – deploy the current server first" >&2; exit 1; }
# open removal: target mode and time of the switch (ms); survives an interruption, only older rows are removed.
# A note for the other mode comes from a switch that never happened and does not count.
pending=.stripe-forget-pending
if [ -s "$pending" ] && [ "$(cut -d' ' -f1 "$pending")" != "$mode" ]; then rm "$pending"; fi
current=$(grep -q '^STRIPE_LIVE=true' .env.cloud && echo live || echo test)
if [ "$current" != "$mode" ]; then
  count=$(dc exec -T postgres psql -U alraune -d alraune -Atc "SELECT count(*) FROM subscriptions WHERE provider = 'stripe'")
  if [ "$count" != 0 ]; then
    [ -n "$forget" ] || { echo "$count subscription(s) from $current mode in the database – see --forget-subscriptions" >&2; exit 1; }
    mkdir -p backups
    dump="backups/alraune-$(date +%Y%m%d-%H%M%S)-before-$mode.dump"
    dc exec -T postgres pg_dump -U alraune -Fc alraune > "$dump"
    dc exec -T postgres pg_restore -l < "$dump" >/dev/null
    echo "Database saved: $dump"
    echo "$mode $(date +%s)000" > "$pending"
  fi
fi

backup=".env.cloud.bak-$(date +%Y%m%d-%H%M%S)"
cp -p .env.cloud "$backup"
tmp=$(mktemp .env.cloud.XXXXXX)
pattern="^($(tr ' ' '|' <<<"$vars"))="
{ grep -vE "$pattern" .env.cloud; grep -E "$pattern" "$src"; } > "$tmp"
mv "$tmp" .env.cloud
up() { dc up -d --wait --pull never sync; }
if ! up; then
  echo "Start failed – going back to $backup" >&2
  cp -p "$backup" .env.cloud
  rm -f "$pending"
  up
  exit 1
fi

if [ -s "$pending" ]; then
  before=$(cut -d' ' -f2 "$pending" | tr -cd 0-9)
  dc exec -T postgres psql -U alraune -d alraune -v ON_ERROR_STOP=1 -q --single-transaction \
    -c "DELETE FROM invoices WHERE provider = 'stripe' AND created_at <= $before" \
    -c "DELETE FROM billing_events WHERE provider = 'stripe' AND received_at <= $before" \
    -c "DELETE FROM subscriptions WHERE provider = 'stripe' AND updated_at <= $before"
  rm "$pending"
  echo "Subscriptions, invoices and events from the previous mode removed"
fi

# only the endpoint of the active mode stays enabled: the other one would get "wrong signature" for every event
endpoint() { # endpoint FILE DISABLED → status
  local key hook
  key=$(sed -n 's/^STRIPE_SECRET_KEY=//p' "$1"); hook=$(sed -n 's/^STRIPE_WEBHOOK_ID=//p' "$1")
  printf 'header = "Authorization: Bearer %s"\n' "$key" |
    curl -sS -K - -d "disabled=$2" "https://api.stripe.com/v1/webhook_endpoints/$hook" | jq -r '.status // .error.code // .error.type'
}
status=$(endpoint "$src" false) || status=unreachable
if [ "$status" != enabled ]; then
  echo "WARNING: the server runs in Stripe $mode mode, but its webhook is not on ($status) – payments would not unlock anything." >&2
  echo "The key needs write access to Webhook Endpoints. Fix it and run this script again, or go back with the other mode." >&2
  exit 1
fi
echo "Alraune Cloud runs in Stripe $mode mode. Webhook: $status. Backup: $backup"
other=".env.stripe-$([ "$mode" = live ] && echo test || echo live)"
if grep -q '^STRIPE_WEBHOOK_ID=.' "$other" 2>/dev/null; then echo "Webhook of the other mode: $(endpoint "$other" true)"; fi
