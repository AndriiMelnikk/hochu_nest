#!/usr/bin/env bash
# Підключення Google Analytics 4 до сторінки «Трафік» в адмінці.
# Запускати з Mac, ключ сервісного акаунта передається через stdin і не лишає копій:
#   ssh agropan-vps /opt/shukayu/set-ga-credentials.sh 123456789 < ~/Downloads/key.json
# 123456789 — Property ID з GA (Admin → Property details), не G-XXXX.
set -euo pipefail
cd /opt/shukayu

PROPERTY_ID="${1:-}"
[[ "$PROPERTY_ID" =~ ^[0-9]{5,15}$ ]] || { echo "Перший аргумент — числовий Property ID з GA" >&2; exit 1; }
[ -t 0 ] && { echo "Передайте JSON-ключ через stdin: ... < key.json" >&2; exit 1; }

KEY_B64="$(python3 -c '
import json, sys, base64
k = json.load(sys.stdin)
assert k.get("type") == "service_account" and k.get("client_email") and k.get("private_key")
print(base64.b64encode(json.dumps(k, separators=(",", ":")).encode()).decode())
')" || { echo "Це не JSON-ключ сервісного акаунта Google" >&2; exit 1; }

cp -p api.env api.env.bak
tmp="$(mktemp)"; chmod 600 "$tmp"
grep -v -e '^GA_PROPERTY_ID=' -e '^GA_SERVICE_ACCOUNT_KEY_B64=' api.env > "$tmp" || true
printf 'GA_PROPERTY_ID=%s\nGA_SERVICE_ACCOUNT_KEY_B64=%s\n' "$PROPERTY_ID" "$KEY_B64" >> "$tmp"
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

echo "Перевіряю доступ до GA4..."
docker exec shukayu-api node -e '
const { GoogleAuth } = require("google-auth-library");
const k = JSON.parse(Buffer.from(process.env.GA_SERVICE_ACCOUNT_KEY_B64, "base64").toString());
new GoogleAuth({ credentials: { client_email: k.client_email, private_key: k.private_key },
  scopes: ["https://www.googleapis.com/auth/analytics.readonly"] })
  .getClient()
  .then((c) => c.request({ method: "POST",
    url: `https://analyticsdata.googleapis.com/v1beta/properties/${process.env.GA_PROPERTY_ID}:runRealtimeReport`,
    data: { metrics: [{ name: "activeUsers" }] } }))
  .then((r) => console.log("OK: GA4 підключено, зараз на сайті:", r.data.rows?.[0]?.metricValues?.[0]?.value ?? 0))
  .catch((e) => { console.error("Помилка GA4:", e.response?.data?.error?.message ?? e.message);
    console.error("Сервісний акаунт:", k.client_email); process.exit(1); });
'
