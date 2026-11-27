#!/usr/bin/env bash
# Consistent PostgreSQL custom-format backup; no deletion or automatic retention policy.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"
umask 077
backup_dir="$DEPLOY_DIR/backups"
mkdir -p -- "$backup_dir"
temporary="$(mktemp "$backup_dir/.backup-XXXXXXXX")"
trap 'rm -f -- "$temporary"' EXIT
dc exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-privileges' > "$temporary"
dc exec -T db pg_restore --list < "$temporary" >/dev/null
target="$backup_dir/flag-guard-$(date -u +%Y%m%dT%H%M%SZ)-${RANDOM}.dump"
mv -- "$temporary" "$target"
sha256sum "$target" > "$target.sha256"
echo "Backup saved and archive directory verified: $target"
