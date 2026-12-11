#!/usr/bin/env bash
# Sets up agents' mailboxes for a TALOS server (docs/adr/doug-0134-agent-mailbox.md): publishes the Cloudflare
# Email Worker in this folder, makes its bucket for messages the server couldn't take yet, gives it the shared secret,
# turns Email Routing on for the domain and points its catch-all at the Worker. Then prints the two lines the server's
# .env needs.
#
#   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… ./install.sh --domain agents.example.com --server https://talos.example.com
#
# The token needs: Workers Scripts (edit), Workers R2 Storage (edit), Email Routing Rules (edit), Email Routing
# Addresses (edit), Zone Settings (edit) and DNS (edit) on the domain's zone, and Zone (read). The domain must be a
# zone in that account, or a subdomain of one. Needs curl, node and npx (for wrangler).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
domain=""
server=""
name="talos-agent-mail"
bucket="talos-agent-mail-pending"
secret="${AGENT_MAIL_SECRET:-}"
# A secret passed in is never printed back: the summary names it instead.
secret_given=0
[ -n "$secret" ] && secret_given=1
force=0

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
  echo
  echo "Options: --domain D (required), --server URL (required), --name WORKER (default $name),"
  echo "         --bucket R2_BUCKET (default $bucket), --force (replace a catch-all rule that goes elsewhere)."
  echo "         AGENT_MAIL_SECRET in the environment reuses a secret; otherwise a new one is made."
}

while [ $# -gt 0 ]; do
  case "$1" in
  --domain) domain="${2:-}"; shift 2 ;;
  --server) server="${2:-}"; shift 2 ;;
  --name) name="${2:-}"; shift 2 ;;
  --bucket) bucket="${2:-}"; shift 2 ;;
  --force) force=1; shift ;;
  -h | --help) usage; exit 0 ;;
  *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

die() { echo "install.sh: $*" >&2; exit 1; }
domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')"
[ -n "$domain" ] || die "--domain is required"
[ -n "$server" ] || die "--server is required"
case "$server" in https://*) ;; *) die "--server must be the server's https address" ;; esac
server="${server%/}"
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || die "set CLOUDFLARE_API_TOKEN"
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || die "set CLOUDFLARE_ACCOUNT_ID"
for tool in curl node npx; do command -v "$tool" >/dev/null || die "$tool is needed"; done
if [ -z "$secret" ]; then
  secret="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"
fi
[ "${#secret}" -ge 32 ] || die "AGENT_MAIL_SECRET must be at least 32 characters"

api="https://api.cloudflare.com/client/v4"
cf() { # method path [json]
  local out
  out="$(curl -sS -X "$1" "$api$2" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" ${3:+--data "$3"})"
  node -e '
    const r = JSON.parse(process.argv[1]);
    if (!r.success) { console.error(JSON.stringify(r.errors ?? r)); process.exit(1); }
    process.stdout.write(JSON.stringify(r.result ?? null));
  ' "$out"
}
json() { node -e "const v = JSON.parse(process.argv[1]); const f = $2; const out = f(v); process.stdout.write(out == null ? '' : String(out));" "$1"; }

echo "1/5 Finding the zone of $domain"
zone_id=""
zone_name=""
candidate="$domain"
while [ -n "$candidate" ] && [ -z "$zone_id" ]; do
  found="$(cf GET "/zones?name=$candidate&account.id=$CLOUDFLARE_ACCOUNT_ID")"
  zone_id="$(json "$found" '(z) => z[0]?.id')"
  zone_name="$candidate"
  case "$candidate" in *.*.*) candidate="${candidate#*.}" ;; *) candidate="" ;; esac
done
[ -n "$zone_id" ] || die "no zone for $domain in this Cloudflare account"
echo "    zone $zone_name ($zone_id)"

echo "2/5 Publishing the Worker $name"
cd "$here"
npx --yes wrangler@4 r2 bucket create "$bucket" >/dev/null 2>&1 || true
npx --yes wrangler@4 deploy --name "$name" --var "TALOS_URL:$server" >/dev/null
printf '%s' "$secret" | npx --yes wrangler@4 secret put TALOS_SECRET --name "$name" >/dev/null

echo "3/5 Turning Email Routing on"
if [ "$domain" = "$zone_name" ]; then
  cf POST "/zones/$zone_id/email/routing/enable" '{}' >/dev/null || true
else
  # A subdomain gets Email Routing's MX and SPF records of its own.
  cf POST "/zones/$zone_id/email/routing/dns" "{\"name\":\"$domain\"}" >/dev/null || true
fi

echo "4/5 Pointing the catch-all at the Worker"
current="$(cf GET "/zones/$zone_id/email/routing/rules/catch_all")"
goes="$(json "$current" '(r) => r?.enabled ? (r.actions ?? []).map((a) => a.type + ":" + (a.value ?? []).join(",")).join(" ") : ""')"
if [ -n "$goes" ] && [ "$goes" != "worker:$name" ] && [ "$force" != 1 ]; then
  die "the zone's catch-all already goes to $goes; run again with --force to send it to the Worker"
fi
cf PUT "/zones/$zone_id/email/routing/rules/catch_all" \
  "{\"enabled\":true,\"name\":\"TALOS agents\",\"matchers\":[{\"type\":\"all\"}],\"actions\":[{\"type\":\"worker\",\"value\":[\"$name\"]}]}" >/dev/null

echo "5/5 Checking the server"
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$server/api/webhooks/agent-mail" -H 'content-type: message/rfc822' --data 'x' || true)"
case "$code" in
401) echo "    the server answers and has agent mailboxes on" ;;
503) echo "    the server answers; agent mailboxes are still off there (add the lines below and restart it)" ;;
*) echo "    the server answered $code at $server/api/webhooks/agent-mail: check the address" ;;
esac

cat <<EOF

Done. Add to the TALOS server's .env and restart it:

AGENT_MAIL_DOMAIN=$domain
AGENT_MAIL_SECRET=$([ "$secret_given" = 1 ] && echo "(the AGENT_MAIL_SECRET you passed)" || echo "$secret")

Each agent then gets its address on its page (Caixa de e-mail). Replies go out through the server's email sender
(MILLIONSEND_API_KEY or SMTP_URL), which must be allowed to send as $domain.
EOF
