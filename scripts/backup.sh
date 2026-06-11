#!/bin/bash
# scripts/backup.sh
# Cron: 0 2 * * * root /opt/ontaphe-api/scripts/backup.sh >> /var/log/ontaphe-backup.log 2>&1

set -euo pipefail
BACKUP_DIR="/var/backups/ontaphe"
DB_NAME="ontaphe"
DB_USER="ontaphe_app"
KEEP_DAYS=14
mkdir -p "$BACKUP_DIR"
FILE="${BACKUP_DIR}/ontaphe_$(date +%Y%m%d_%H%M%S).sql.gz"
PGPASSFILE="/root/.pgpass" pg_dump -h localhost -U "$DB_USER" -d "$DB_NAME" | gzip > "$FILE"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Backup OK: $FILE ($(du -sh "$FILE" | cut -f1))"
find "$BACKUP_DIR" -name "*.sql.gz" -mtime +"$KEEP_DAYS" -delete
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Cleaned backups older than ${KEEP_DAYS} days"
