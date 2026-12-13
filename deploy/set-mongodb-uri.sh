#!/usr/bin/env bash
# Заміна MONGODB_URI для API Шукаю (після зміни пароля в MongoDB Atlas).
#   ssh -t agropan-vps /opt/shukayu/set-mongodb-uri.sh
# Рядок вводиться приховано, старий api.env зберігається як api.env.bak.
set -euo pipefail
cd /opt/shukayu

read -rsp "Новий MONGODB_URI (mongodb+srv://...): " URI; echo
[[ "$URI" =~ ^mongodb(\+srv)?://[^[:space:]]+$ ]] || { echo "Це не схоже на рядок підключення MongoDB" >&2; exit 1; }

cp -p api.env api.env.bak
tmp="$(mktemp)"; chmod 600 "$tmp"
grep -v '^MONGODB_URI=' api.env > "$tmp" || true
printf 'MONGODB_URI=%s\n' "$URI" >> "$tmp"
mv "$tmp" api.env; chmod 600 api.env

docker compose up -d --force-recreate api >/dev/null
echo "Перезапускаю API, перевіряю підключення до бази..."
for _ in $(seq 1 30); do
  if curl -fs -o /dev/null http://127.0.0.1:3101/api/version; then
    echo "OK: API запущено з новим MONGODB_URI"; exit 0
  fi
  sleep 2
done
echo "API не стартував — повертаю старий api.env" >&2
cp -p api.env.bak api.env
docker compose up -d --force-recreate api >/dev/null
docker logs --tail 20 shukayu-api 2>&1 | tail -5 >&2
exit 1
