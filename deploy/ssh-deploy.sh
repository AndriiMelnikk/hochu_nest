#!/usr/bin/env bash
# Примусова команда для SSH deploy-ключа GitHub Actions (authorized_keys: command="...").
# Ключ не дає shell: дозволено лише  "deploy <web|api> <ghcr_token> <ghcr_user>".
set -euo pipefail

read -r action service token user extra <<<"${SSH_ORIGINAL_COMMAND:-}"

deny() { logger -t shukayu-deploy "denied: $1"; echo "denied: $1" >&2; exit 1; }

[ "${action:-}" = "deploy" ] || deny "unknown action"
[ -z "${extra:-}" ] || deny "extra arguments"
case "${service:-}" in web|api) ;; *) deny "unknown service" ;; esac

# Токен і логін потрібні лише для приватних образів; дивний формат — просто ігноруємо
[[ "${user:-}" =~ ^[A-Za-z0-9-]{1,39}$ ]] || user=""
[[ "${token:-}" =~ ^[A-Za-z0-9_.-]{1,512}$ ]] || token=""
logger -t shukayu-deploy "deploy $service started"

GHCR_USER="$user" GHCR_TOKEN="$token" exec /opt/shukayu/deploy.sh "$service"
