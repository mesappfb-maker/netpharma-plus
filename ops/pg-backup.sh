#!/bin/bash
# Sauvegarde PostgreSQL quotidienne — à planifier dans le conteneur `db`.
# Exemple (cron dans l'hôte, ou `crond` dans l'image) :
#   17 3 * * * docker compose exec -T db /usr/local/bin/pg-backup
#
# Chaque dump est produit par pg_dump puis compressé (gzip), nommé à l'horodatage UTC,
# et les dumps plus vieux que RETENTION_DAYS sont supprimés.
set -eu -o pipefail

PGDATA_BACKUP="${PGDATA_BACKUP:-/var/lib/postgresql/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$PGDATA_BACKUP"
FILE="$PGDATA_BACKUP/netpharma-$STAMP.sql.gz"

pg_dump -U pos -d netpharma | gzip -9 > "$FILE.tmp"
mv "$FILE.tmp" "$FILE"

# Intégrité minimale : le gzip doit se décompresser sans erreur.
gzip -t "$FILE"

find "$PGDATA_BACKUP" -name 'netpharma-*.sql.gz' -mtime +"$RETENTION_DAYS" -delete

echo "backup ok: $FILE ($(du -h "$FILE" | cut -f1))"
