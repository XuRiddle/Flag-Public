#!/usr/bin/env bash
# Restore into a new database only. Never overwrite or switch the active application database.
set -Eeuo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"
backup="${1:-}"
target="${2:-}"
if [[ ! -f "$backup" || ! "$target" =~ ^flag_restore_[a-z0-9_]{1,40}$ ]]; then
    echo 'Usage: bash restore-new-database.sh /absolute/backup.dump flag_restore_YYYYMMDD' >&2
    exit 2
fi
dc exec -T db pg_restore --list < "$backup" >/dev/null
# createdb fails if the target already exists; no DROP, --clean, or --create restore.
dc exec -T db sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$target"
dc exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" --dbname="$1" --no-owner --no-privileges --exit-on-error --single-transaction' sh "$target" < "$backup"
echo "Restored into $target. The running application still uses its original database."
echo 'Verify data and test accounts before any deliberate switch of POSTGRES_DB and API restart.'
