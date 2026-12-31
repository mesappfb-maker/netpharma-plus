#!/bin/bash
# Restauration d'une sauvegarde PostgreSQL (script monté dans le conteneur `db`).
#
#   1. Arrêter l'API et le worker (plus aucune écriture) :
#        docker compose stop api worker
#   2. Lister les dumps disponibles :
#        docker compose exec db ls /var/lib/postgresql/backups
#   3. Restaurer :
#        docker compose exec db /usr/local/bin/pg-restore \
#          /var/lib/postgresql/backups/netpharma-20261013T031700Z.sql.gz
#   4. Redémarrer :
#        docker compose up -d api worker
#
# ATTENTION : le schéma public est DROP puis recréé. La base en place est perdue.
# S'exécute en local du conteneur, donc via la socket unix et le rôle superuser
# `postgres` de l'image officielle : aucune identification à fournir.
set -eu -o pipefail

DUMP="${1:?chemin du dump .sql.gz requis}"
DB_NAME="${POSTGRES_DB:-netpharma}"

[ -f "$DUMP" ] || { echo "dump introuvable: $DUMP" >&2; exit 1; }
gzip -t "$DUMP" || { echo "dump corrompu: $DUMP" >&2; exit 1; }

psql -v ON_ERROR_STOP=1 --single-transaction <<SQL
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
ALTER SCHEMA public OWNER TO ${POSTGRES_USER:-pos};
SQL

gunzip -c "$DUMP" | psql -v ON_ERROR_STOP=1 -d "$DB_NAME"

psql -v ON_ERROR_STOP=1 -d "$DB_NAME" -At \
  -c "SELECT count(*) FROM django_migrations;" \
  | { read -r count && [ "$count" -gt 0 ] || { echo "restauration suspecte: 0 migration" >&2; exit 1; }; }

echo "restauration terminée: $DUMP"
