#!/usr/bin/env bash
# Creates what Alraune Cloud needs at Stripe – products, prices, webhook endpoint, two customer portal configurations –
# and only what is missing. Run on the server in /opt/alraune-cloud:
#   ./stripe-setup.sh test    # sandbox, key from .env.cloud (or .env.stripe-test)
#   ./stripe-setup.sh live    # asks once for the live key (hidden input) and keeps it in .env.stripe-live (mode 600)
#   ./stripe-setup.sh live --key-only    # only asks for the key and stores it, creates nothing
# The Stripe account is shared with other products: this script never changes or deletes objects it did not create,
# never touches the default portal configuration and no account-wide settings. Its objects carry metadata app=alraune.
# Amounts come from TIERS_JSON in .env.cloud. Nothing is switched over here – that is stripe-mode.sh.
# Restricted key, permissions "write": Checkout Sessions, Customer portal, Subscriptions, Products, Prices,
# Webhook Endpoints. Products and Prices can be taken away again after this script; stripe-mode.sh still needs Webhook Endpoints.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mode="${1:-}"
case "$mode" in test | live) ;; *) echo "usage: $0 test|live [--key-only]" >&2; exit 1 ;; esac
option="${2:-}"
case "$option" in '' | --key-only) ;; *) echo "unknown option $option" >&2; exit 1 ;; esac
out=".env.stripe-$mode"
val() { [ -f "$2" ] && sed -n "s/^$1=//p" "$2" | tail -1 | sed -E "s/^'(.*)'\$/\1/; s/^\"(.*)\"\$/\1/" || true; }
put() { # put KEY VALUE: replace a line in $out
  local tmp; tmp=$(mktemp "$out.XXXXXX")
  { [ -f "$out" ] && grep -v "^$1=" "$out" || true; printf '%s\n' "$1=$2"; } > "$tmp"
  mv "$tmp" "$out"
}

key=
# --key-only live always asks, so that the key can be replaced
[ "$mode$option" = live--key-only ] || key=$(val STRIPE_SECRET_KEY "$out")
[ -n "$key" ] || [ "$mode" = live ] || key=$(val STRIPE_SECRET_KEY .env.cloud)
if [ -z "$key" ]; then
  read -rsp "Stripe live key for Alraune (restricted key, input stays hidden): " key; echo
fi
case "$mode:$key" in
  test:sk_test_* | test:rk_test_* | live:rk_live_* | live:sk_live_*) ;;
  *) echo "This is not a $mode key." >&2; exit 1 ;;
esac

# the key goes to curl via stdin, never into the process list
api() { # api METHOD PATH [curl args…] → body; Stripe's error message on stderr
  local method=$1 path=$2 body; shift 2
  body=$(printf 'header = "Authorization: Bearer %s"\nheader = "Stripe-Version: 2025-03-31.basil"\n' "$key" |
    curl -sS -g --max-time 30 -K - -X "$method" "$@" "https://api.stripe.com$path") || return 1
  # "set -e" does not apply inside $(…): a broken answer must not look like "nothing found" and create things twice
  jq -e 'type=="object" and (has("object") or has("error"))' >/dev/null 2>&1 <<<"$body" || { echo "Unexpected answer from Stripe" >&2; return 1; }
  if jq -e .error >/dev/null <<<"$body"; then
    [ "$(jq -r .error.code <<<"$body")" = resource_missing ] && return 44
    jq -r '"Stripe: " + .error.message' <<<"$body" | sed -E 's/(sk|rk)_(test|live)_[A-Za-z0-9*]+/\1_\2_…/g' >&2
    return 1
  fi
  printf '%s' "$body"
}

# restricted keys may start with sk_live_, too: a key that can read the account balance has more rights than Alraune needs
# (403 = no permission for that; anything else, also an error, does not count as restricted)
if [ "$mode" = live ]; then
  code=$(printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -sS --max-time 30 -o /dev/null -w '%{http_code}' -K - https://api.stripe.com/v1/balance) || code=000
  [ "$code" = 403 ] || {
    echo "Not accepted (balance answers $code, expected 403): please use a restricted key with only the rights named in this script." >&2
    exit 1
  }
fi

if [ "$option" = --key-only ]; then
  api GET '/v1/products?limit=1' >/dev/null
  put STRIPE_SECRET_KEY "$key"
  echo "Key accepted by Stripe and stored in $out. Nothing has been created."
  exit 0
fi

tiers=$(val TIERS_JSON .env.cloud)
[ -n "$tiers" ] || { echo "TIERS_JSON is missing in .env.cloud" >&2; exit 1; }

for tier in pro team; do
  name="Alraune $(jq -r --arg t "$tier" '.[]|select(.tier==$t).name' <<<"$tiers")"
  id="alraune_$tier"
  rc=0; product=$(api GET "/v1/products/$id") || rc=$?
  if [ $rc = 44 ]; then
    api POST /v1/products -d "id=$id" --data-urlencode "name=$name" -d 'metadata[app]=alraune' >/dev/null
    echo "created  product $id ($name)"
  elif [ $rc != 0 ]; then exit 1
  else
    [ "$(jq -r .active <<<"$product")" = true ] || { echo "Product $id is archived – please check" >&2; exit 1; }
    echo "exists   product $id"
  fi
  for interval in month year; do
    field=$([ $interval = month ] && echo priceMonthly || echo priceYearly)
    cents=$(jq -r --arg t "$tier" --arg f "$field" '.[]|select(.tier==$t)|(.[$f]*100|round)' <<<"$tiers")
    currency=$(jq -r --arg t "$tier" '.[]|select(.tier==$t).currency|ascii_downcase' <<<"$tiers")
    lookup="alraune_${tier}_${interval}ly"
    price=$(api GET "/v1/prices?active=true&lookup_keys[]=$lookup")
    price=$(jq -c '.data[0]//empty' <<<"$price")
    if [ -z "$price" ]; then
      price=$(api POST /v1/prices -d "product=$id" -d "unit_amount=$cents" -d "currency=$currency" -d "recurring[interval]=$interval" \
        -d "lookup_key=$lookup" -d tax_behavior=inclusive -d 'metadata[app]=alraune')
      echo "created  price $(jq -r .id <<<"$price") $lookup $cents $currency"
    else
      jq -e --arg p "$id" --argjson c "$cents" --arg cur "$currency" --arg i "$interval" \
        '.product==$p and .unit_amount==$c and .currency==$cur and .recurring.interval==$i' >/dev/null <<<"$price" ||
        { echo "Price $lookup at Stripe does not match TIERS_JSON – please check" >&2; exit 1; }
      echo "exists   price $(jq -r .id <<<"$price") $lookup $cents $currency"
    fi
    pid=$(jq -r .id <<<"$price")
    tiers=$(jq -c --arg t "$tier" --arg f "$([ $interval = month ] && echo stripePriceMonthly || echo stripePriceYearly)" --arg p "$pid" \
      'map(if .tier==$t then .[$f]=$p else . end)' <<<"$tiers")
    printf -v "${tier}_$interval" %s "$pid"
  done
done

# Customer portal: "plans" with a switch between Pro and Team, "seats" for subscriptions with several seats (only month/year)
portals=$(api GET '/v1/billing_portal/configurations?active=true&limit=100')
portal() { # portal KIND VARIABLE [curl args…]
  local kind=$1 var=$2 id; shift 2
  id=$(jq -r --arg k "$kind" '[.data[]|select(.metadata.app=="alraune" and .metadata.kind==$k and (.is_default|not))][0].id//empty' <<<"$portals")
  if [ -z "$id" ]; then
    id=$(api POST /v1/billing_portal/configurations -d 'metadata[app]=alraune' -d "metadata[kind]=$kind" \
      -d 'features[invoice_history][enabled]=true' -d 'features[payment_method_update][enabled]=true' \
      -d 'features[customer_update][enabled]=true' -d 'features[customer_update][allowed_updates][]=name' \
      -d 'features[customer_update][allowed_updates][]=email' -d 'features[customer_update][allowed_updates][]=address' \
      -d 'features[customer_update][allowed_updates][]=tax_id' \
      -d 'features[subscription_cancel][enabled]=true' -d 'features[subscription_cancel][mode]=at_period_end' \
      -d 'features[subscription_update][enabled]=true' -d 'features[subscription_update][default_allowed_updates][]=price' \
      -d 'features[subscription_update][proration_behavior]=always_invoice' "$@" | jq -r .id)
    echo "created  portal configuration $id ($kind)"
  else echo "exists   portal configuration $id ($kind)"; fi
  put "$var" "$id"
}
p="features[subscription_update][products]"
portal plans STRIPE_PORTAL_CONFIGURATION -d "${p}[0][product]=alraune_pro" -d "${p}[0][prices][]=$pro_month" -d "${p}[0][prices][]=$pro_year" \
  -d "${p}[1][product]=alraune_team" -d "${p}[1][prices][]=$team_month" -d "${p}[1][prices][]=$team_year"
portal seats STRIPE_PORTAL_CONFIGURATION_SEATS -d "${p}[0][product]=alraune_team" -d "${p}[0][prices][]=$team_month" -d "${p}[0][prices][]=$team_year"

put STRIPE_SECRET_KEY "$key"
put TIERS_JSON "'$tiers'"
put BILLING_PROVIDER stripe
put BILLING_MOCK_UNSAFE false
put STRIPE_LIVE "$([ "$mode" = live ] && echo true || echo false)"

# Webhook: found by address. A new endpoint starts disabled, because until the switch the server does not know its secret.
url="https://$(val CLOUD_HOST .env.cloud)/v1/billing/webhook"
hook=$(api GET '/v1/webhook_endpoints?limit=100')
hook=$(jq -c --arg u "$url" '[.data[]|select(.url==$u)][0]//empty' <<<"$hook")
if [ -z "$hook" ]; then
  hook=$(api POST /v1/webhook_endpoints --data-urlencode "url=$url" -d api_version=2025-03-31.basil -d 'metadata[app]=alraune' \
    --data-urlencode 'description=Alraune Cloud' \
    -d 'enabled_events[]=checkout.session.completed' -d 'enabled_events[]=customer.subscription.created' \
    -d 'enabled_events[]=customer.subscription.updated' -d 'enabled_events[]=customer.subscription.deleted' \
    -d 'enabled_events[]=invoice.paid' -d 'enabled_events[]=invoice.payment_failed')
  put STRIPE_WEBHOOK_SECRET "$(jq -r .secret <<<"$hook")"
  api POST "/v1/webhook_endpoints/$(jq -r .id <<<"$hook")" -d disabled=true >/dev/null
  echo "created  webhook $(jq -r .id <<<"$hook") (disabled until stripe-mode.sh $mode)"
else
  jq -e '["checkout.session.completed","customer.subscription.created","customer.subscription.updated","customer.subscription.deleted","invoice.paid","invoice.payment_failed"] - .enabled_events == []' >/dev/null <<<"$hook" ||
    { echo "Webhook $(jq -r .id <<<"$hook") does not receive all needed events – please check" >&2; exit 1; }
  echo "exists   webhook $(jq -r .id <<<"$hook")"
  if [ -z "$(val STRIPE_WEBHOOK_SECRET "$out")" ]; then
    [ "$mode" = test ] && secret=$(val STRIPE_WEBHOOK_SECRET .env.cloud) || secret=
    [ -n "$secret" ] || { echo "Its signing secret is not known here – please check" >&2; exit 1; }
    put STRIPE_WEBHOOK_SECRET "$secret"
  fi
fi
put STRIPE_WEBHOOK_ID "$(jq -r .id <<<"$hook")"
echo "Done. Values for the $mode mode are in $out, nothing has been switched over."
