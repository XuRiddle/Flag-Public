#!/usr/bin/env bash
# Build/load application images, preserve the external database volume, and await health checks.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"
mode="${1:---build}"
if [[ "$mode" != '--build' && "$mode" != '--no-build' ]]; then
    echo 'Usage: bash start.sh [--build|--no-build]' >&2
    exit 2
fi
volume="$(env_value DB_VOLUME_NAME)"
if [[ ! "$volume" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ || "$volume" == 'flag-demo_flag_guard_postgres' ]]; then
    echo 'Set a dedicated production DB_VOLUME_NAME; the local development volume is forbidden.' >&2
    exit 1
fi
if [[ -n "$(dc ps --status running -q db)" ]]; then
    bash "$DEPLOY_DIR/backup.sh"
fi
docker volume create --label flag-guard.role=production-database "$volume" >/dev/null
dc up -d "$mode" --wait --wait-timeout 240
dc ps
echo 'Services passed container health checks. Verify the public URL, login and backup before handing over.'
