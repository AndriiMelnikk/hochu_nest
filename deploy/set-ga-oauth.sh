#!/usr/bin/env bash
# Зберігає OAuth-доступ до GA4 (власника GA) для сторінки «Трафік».
# Викликається з deploy/ga-oauth-login.mjs, вручну не запускається:
#   ... | ssh agropan-vps /opt/shukayu/set-ga-oauth.sh 570857268
# stdin — JSON {client_id, client_secret, refresh_token}. OAuth має пріоритет
# над ключем сервісного акаунта (GA_SERVICE_ACCOUNT_KEY_B64).
set -euo pipefail
cd /opt/shukayu

PROPERTY_ID="${1:-}"
[[ "$PROPERTY_ID" =~ ^[0-9]{5,15}$ ]] || { echo "Перший аргумент — числовий Property ID з GA" >&2; exit 1; }
[ -t 0 ] && { echo "Запускайте через deploy/ga-oauth-login.mjs" >&2; exit 1; }

OAUTH_B64="$(python3 -c '
import json, sys, base64
k = json.load(sys.stdin)
assert all(k.get(f) for f in ("client_id", "client_secret", "refresh_token"))
k = {f: k[f] for f in ("client_id", "client_secret", "refresh_token")}
print(base64.b64encode(json.dumps(k, separators=(",", ":")).encode()).decode())
')" || { echo "Очікується JSON з client_id, client_secret, refresh_token" >&2; exit 1; }

cp -p api.env api.env.bak
tmp="$(mktemp)"; chmod 600 "$tmp"
grep -v -e '^GA_PROPERTY_ID=' -e '^GA_OAUTH_B64=' api.env > "$tmp" || true
printf 'GA_PROPERTY_ID=%s\nGA_OAUTH_B64=%s\n' "$PROPERTY_ID" "$OAUTH_B64" >> "$tmp"
mv "$tmp" api.env; chmod 600 api.env

docker compose up -d --force-recreate api >/dev/null
echo "Перезапускаю API..."
for _ in $(seq 1 30); do
  curl -fs -o /dev/null http://127.0.0.1:3101/api/version && break
  sleep 2
done
if ! curl -fs -o /dev/null http://127.0.0.1:3101/api/version; then
  echo "API не стартував — повертаю старий api.env" >&2
  cp -p api.env.bak api.env
  docker compose up -d --force-recreate api >/dev/null
  exit 1
fi

echo "Перевіряю доступ до GA4 з сервера..."
docker exec shukayu-api node -e '
const { OAuth2Client } = require("google-auth-library");
const k = JSON.parse(Buffer.from(process.env.GA_OAUTH_B64, "base64").toString());
const c = new OAuth2Client(k.client_id, k.client_secret);
c.setCredentials({ refresh_token: k.refresh_token });
c.request({ method: "POST",
  url: `https://analyticsdata.googleapis.com/v1beta/properties/${process.env.GA_PROPERTY_ID}:runRealtimeReport`,
  data: { metrics: [{ name: "activeUsers" }] } })
  .then((r) => console.log("OK: GA4 підключено, зараз на сайті:", r.data.rows?.[0]?.metricValues?.[0]?.value ?? 0))
  .catch((e) => { console.error("Помилка GA4:", e.response?.data?.error?.message ?? e.message); process.exit(1); });
'
