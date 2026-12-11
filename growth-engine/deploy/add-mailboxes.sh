#!/usr/bin/env bash
# Add N website-pitch mailboxes (web1..webN@domain) on extra sending domains, mail-only (no website/nginx change).
# Usage (root):  bash add-mailboxes.sh 5 gethowwise.com pannapdf.in ...
# New mailboxes are created INACTIVE; activate them in the dashboard after the domain's DNS (MX, SPF, DKIM, DMARC) is live.
# DKIM public keys are written to /opt/growth-engine/data/dkim-<domain>.txt
set -euo pipefail
N="${1:?count}"; shift
MAILHOST=mail.taxguruji.cloud; ENGINE=/opt/growth-engine; DIR=/opt/mailserver
TOKEN=$(cd "$ENGINE" && node -e "const D=require('better-sqlite3');const d=new D('data/engine.db',{readonly:true});console.log(d.prepare(\"select value from settings where key='internal_token'\").get().value)")
LIST=$(docker exec mailserver setup email list 2>/dev/null || true)
for DOMAIN in "$@"; do
  [[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "bad domain $DOMAIN"; continue; }
  for i in $(seq 1 "$N"); do
    BOX="web$i@$DOMAIN"
    if echo "$LIST" | grep -q " $BOX "; then echo "exists: $BOX"; continue; fi
    PW=$(openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 28)
    docker exec mailserver setup email add "$BOX" "$PW" >/dev/null
    curl -fsS -X POST http://127.0.0.1:3200/internal/mailboxes -H "content-type: application/json" -H "x-internal-token: $TOKEN" \
      -d "{\"email\":\"$BOX\",\"from_name\":\"FileConsult Web Studio\",\"purpose\":\"web_pitch\",\"password\":\"$PW\",\"host\":\"$MAILHOST\",\"daily_cap\":35,\"active\":0}" >/dev/null && echo "mailbox ready (inactive): $BOX"
    unset PW
  done
  for a in postmaster abuse dmarc; do docker exec mailserver setup alias add "$a@$DOMAIN" "web1@$DOMAIN" >/dev/null 2>&1 || true; done
  docker exec mailserver setup config dkim keysize 2048 domain "$DOMAIN" >/dev/null 2>&1 || true
done
cd "$DIR" && docker compose restart mailserver >/dev/null; sleep 20
for DOMAIN in "$@"; do
  KEYFILE=$(ls "$DIR"/docker-data/dms/config/opendkim/keys/"$DOMAIN"/*.txt 2>/dev/null | head -1) || true
  [ -n "${KEYFILE:-}" ] && tr -d '\n' < "$KEYFILE" | sed -E 's/.*\( *//; s/ *\).*//; s/"[[:space:]]*"//g; s/"//g; s/[[:space:]]+/ /g' > "$ENGINE/data/dkim-$DOMAIN.txt" && echo "dkim saved: $DOMAIN"
done
echo "ADD_MAILBOXES_DONE"
