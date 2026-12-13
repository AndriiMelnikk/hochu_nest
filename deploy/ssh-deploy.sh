#!/usr/bin/env bash
# Примусова команда для SSH deploy-ключа GitHub Actions (authorized_keys: command="...").
# Ключ не дає shell: дозволено лише  "deploy <web|api> <ghcr_token> <ghcr_user>".
set -euo pipefail

read -r action service token user extra <<<"${SSH_ORIGINAL_COMMAND:-}"

if [ "${action:-}" != "deploy" ] || [ -n "${extra:-}" ]; then
  echo "denied" >&2
  exit 1
fi
case "${service:-}" in web|api) ;; *) echo "denied: unknown service" >&2; exit 1 ;; esac
[[ "${user:-}" =~ ^[A-Za-z0-9-]{1,39}$ ]] || { echo "denied: bad user" >&2; exit 1; }
[[ "${token:-}" =~ ^[A-Za-z0-9_]+$ ]] || { echo "denied: bad token" >&2; exit 1; }

GHCR_USER="$user" GHCR_TOKEN="$token" exec /opt/shukayu/deploy.sh "$service"
