#!/usr/bin/env bash
# Оновлення одного сервісу Шукаю. Викликається з GitHub Actions по SSH:
#   GHCR_USER=... GHCR_TOKEN=... /opt/shukayu/deploy.sh web|api
# GHCR_TOKEN — тимчасовий GITHUB_TOKEN конкретного запуску workflow.
set -euo pipefail

SERVICE="${1:?usage: deploy.sh web|api}"
case "$SERVICE" in web|api) ;; *) echo "unknown service: $SERVICE" >&2; exit 1 ;; esac

cd /opt/shukayu

# Образи публічні (репозиторії публічні) — логін потрібен лише якщо їх зроблять приватними
LOGGED_IN=""
if [ -n "${GHCR_TOKEN:-}" ]; then
  if echo "$GHCR_TOKEN" | docker login ghcr.io -u "${GHCR_USER:-github}" --password-stdin >/dev/null 2>&1; then
    LOGGED_IN=1
  else
    echo "warning: ghcr login failed, pulling anonymously" >&2
  fi
fi

docker compose pull "$SERVICE"
docker compose up -d --no-deps "$SERVICE"

if [ -n "$LOGGED_IN" ]; then
  docker logout ghcr.io >/dev/null 2>&1 || true
fi

# старі образи займають диск, якого на сервері мало
docker image prune -f >/dev/null
docker compose ps "$SERVICE"
docker inspect -f 'version: {{index .Config.Labels "org.opencontainers.image.version"}}  commit: {{index .Config.Labels "org.opencontainers.image.revision"}}' "shukayu-$SERVICE"
