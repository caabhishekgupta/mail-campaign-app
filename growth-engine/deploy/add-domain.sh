#!/usr/bin/env bash
# Add a second sending domain to the existing mail server (mail.taxguruji.cloud) — e.g. fileconsult.store.
# Run as root:  bash growth-engine/deploy/add-domain.sh fileconsult.store you@email.com
# Only adds: go.<domain> (landing/unsubscribe/demo pages), mailbox web@<domain>, aliases, DKIM key.
# Never touches the domain's website (@ / www).
set -euo pipefail
DOMAIN="${1:?domain}"; EMAIL="${2:?email for SSL}"; MAILHOST=mail.taxguruji.cloud; ENGINE=/opt/growth-engine; DIR=/opt/mailserver
cat > /etc/nginx/sites-available/outreach-$DOMAIN <<NG
server {
    listen 80;
    server_name go.$DOMAIN;
    location / { proxy_pass http://127.0.0.1:3200; proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto \$scheme; }
}
NG
ln -sf /etc/nginx/sites-available/outreach-$DOMAIN /etc/nginx/sites-enabled/outreach-$DOMAIN
nginx -t && systemctl reload nginx
certbot --nginx -d "go.$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect || echo "!! certbot go.$DOMAIN failed (DNS not ready?) — rerun later"

TOKEN=$(cd "$ENGINE" && node -e "const D=require('better-sqlite3');const d=new D('data/engine.db',{readonly:true});console.log(d.prepare(\"select value from settings where key='internal_token'\").get().value)")
PW=$(openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 28)
BOX="web@$DOMAIN"
if docker exec mailserver setup email list 2>/dev/null | grep -q " $BOX "; then docker exec mailserver setup email update "$BOX" "$PW" >/dev/null
else docker exec mailserver setup email add "$BOX" "$PW" >/dev/null; fi
curl -fsS -X POST http://127.0.0.1:3200/internal/mailboxes -H "content-type: application/json" -H "x-internal-token: $TOKEN" \
  -d "{\"email\":\"$BOX\",\"from_name\":\"ConsultGuruji Web Studio\",\"purpose\":\"web_pitch\",\"password\":\"$PW\",\"host\":\"$MAILHOST\",\"daily_cap\":30}" >/dev/null && echo "mailbox ready: $BOX"
unset PW
for a in postmaster abuse dmarc unsubscribe; do docker exec mailserver setup alias add "$a@$DOMAIN" "$BOX" >/dev/null 2>&1 || true; done
# web pitch now only from this domain
node -e "const D=require('better-sqlite3');const d=new D('$ENGINE/data/engine.db');console.log('other web_pitch boxes paused:',d.prepare(\"update mailboxes set active=0 where purpose='web_pitch' and email<>?\").run('$BOX').changes)"

docker exec mailserver setup config dkim keysize 2048 domain "$DOMAIN" >/dev/null 2>&1 || true
cd "$DIR" && docker compose restart mailserver >/dev/null; sleep 15
KEYFILE=$(ls "$DIR"/docker-data/dms/config/opendkim/keys/"$DOMAIN"/*.txt | head -1)
tr -d '\n' < "$KEYFILE" | sed -E 's/.*\( *//; s/ *\).*//; s/"[[:space:]]*"//g; s/"//g; s/[[:space:]]+/ /g' > /root/dkim-$DOMAIN.txt
echo "DKIM_LEN=$(wc -c < /root/dkim-$DOMAIN.txt)"
echo "ADD_DOMAIN_DONE"
