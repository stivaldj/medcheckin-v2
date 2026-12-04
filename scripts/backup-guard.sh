#!/bin/sh
# Catch-up do backup. O cron diário (03:15 UTC) não recupera o dia em que o PC estava desligado
# nessa hora; este guarda roda ao subir o container e de hora em hora: se o backup mais novo da
# pasta tiver mais de BACKUP_CATCHUP_HOURS (20 h), faz um agora. `--force` roda sempre (é o que o
# cron diário chama). Um lock (flock) impede duas rodadas ao mesmo tempo.
# Uso: [BACKUP_DIR=/backups] [BACKUP_CATCHUP_HOURS=20] [BACKUP_CMD=/usr/local/bin/backup.sh] backup-guard.sh [--force]
set -eu
DIR="${BACKUP_DIR:-/backups}"
HOURS="${BACKUP_CATCHUP_HOURS:-20}"
CMD="${BACKUP_CMD:-/usr/local/bin/backup.sh}"
LOCK="${BACKUP_LOCK:-/tmp/medcheckin-backup.lock}"
now() { date -u +%FT%TZ; }

if [ "${1:-}" != "--force" ]; then
  RECENT="$(find "$DIR" -maxdepth 1 -name 'medcheckin-*.dump.enc' -mmin "-$((HOURS * 60))" 2>/dev/null | head -n 1)"
  if [ -n "$RECENT" ]; then
    echo "{\"ts\":\"$(now)\",\"msg\":\"backup.catchup_skip\",\"latest\":\"$(basename "$RECENT")\",\"hours\":$HOURS}"
    exit 0
  fi
  echo "{\"ts\":\"$(now)\",\"msg\":\"backup.catchup_run\",\"reason\":\"nenhum backup nas últimas $HOURS h\"}"
fi
if command -v flock >/dev/null 2>&1; then
  exec flock -n "$LOCK" "$CMD"
fi
exec "$CMD"
