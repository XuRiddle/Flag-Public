#!/usr/bin/env bash
set -Eeuo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${FLAG_ENV_FILE:-$DEPLOY_DIR/.env.production}"
if [[ ! -f "$ENV_FILE" ]]; then
    echo 'Missing .env.production. Run prepare-env.py first.' >&2
    exit 1
fi
command -v docker >/dev/null
docker compose version >/dev/null
dc() { docker compose --env-file "$ENV_FILE" -f "$DEPLOY_DIR/compose.production.yml" "$@"; }
env_value() { awk -v key="$1" 'index($0, key "=") == 1 {sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE"; }
dc config --quiet
