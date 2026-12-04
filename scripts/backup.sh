#!/bin/sh
# Backup diário: pg_dump -Fc → cifrado (aes-256-cbc, pbkdf2) com BACKUP_PASSPHRASE → /backups.
# Uso: variáveis PG* (libpq) + BACKUP_PASSPHRASE [+ BACKUP_DIR (default /backups), BACKUP_KEEP_DAYS (14)].
# Cada arquivo ganha um `.sha256` no formato do sha256sum ("<hash>  <arquivo>"): na pasta,
# `sha256sum -c medcheckin-*.dump.enc.sha256` confere.
# Ao terminar sem erro: toca `$BACKUP_DIR/.last_ok` (é por ele que o catch-up decide) e grava
# `backup.last_ok_at` no system_state (é por ele que o scheduler alerta backup atrasado).
# O dump em claro fica fora da pasta de backup (que é sincronizada) e some em qualquer saída; o
# cifrado é escrito como `.part` e só ganha o nome final inteiro.
set -eu
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE obrigatório}"
DIR="${BACKUP_DIR:-/backups}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d)"
OUT="$DIR/medcheckin-$STAMP.dump.enc"
UP_OUT=""
cleanup() {
  rc=$?
  rm -rf "$WORK"
  if [ "$rc" -ne 0 ]; then
    rm -f "$OUT.part" "$DIR/uploads-$STAMP.tar.enc.part"
    echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.failed\",\"exit\":$rc}"
  fi
}
trap cleanup EXIT
command -v openssl >/dev/null 2>&1 || { echo '{"msg":"backup.no_openssl"}'; exit 4; }
mkdir -p "$DIR"

encrypt() { # $1 entrada em claro, $2 destino final
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$1" -out "$2.part" -pass env:BACKUP_PASSPHRASE
  mv "$2.part" "$2"
  (cd "$DIR" && sha256sum "$(basename "$2")") > "$2.sha256"
}

pg_dump -Fc --no-owner --no-acl -f "$WORK/db.dump"
encrypt "$WORK/db.dump" "$OUT"
rm -f "$WORK/db.dump"
SIZE=$(wc -c < "$OUT")
echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.ok\",\"file\":\"$(basename "$OUT")\",\"bytes\":$SIZE,\"sha256\":\"$(awk '{print $1}' "$OUT.sha256")\"}"
# retenção
find "$DIR" -name 'medcheckin-*.dump.enc' -mtime +"$KEEP" -print -delete | sed 's/^/{"msg":"backup.pruned","file":"/;s/$/"}/'
find "$DIR" -name 'medcheckin-*.dump.enc.sha256' -mtime +"$KEEP" -delete
# D38: anexos vivem fora do banco. Segunda parte do backup: tar do volume, cifrado com a mesma frase.
if [ -n "${UPLOADS_DIR:-}" ] && [ -d "$UPLOADS_DIR" ]; then
  UP_OUT="$DIR/uploads-$STAMP.tar.enc"
  tar -C "$UPLOADS_DIR" -cf "$WORK/uploads.tar" .
  encrypt "$WORK/uploads.tar" "$UP_OUT"
  rm -f "$WORK/uploads.tar"
  echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.uploads_ok\",\"file\":\"$(basename "$UP_OUT")\",\"bytes\":$(wc -c < "$UP_OUT")}"
  find "$DIR" -name 'uploads-*.tar.enc' -mtime +"$KEEP" -print -delete | sed 's/^/{"msg":"backup.pruned","file":"/;s/$/"}/'
  find "$DIR" -name 'uploads-*.tar.enc.sha256' -mtime +"$KEEP" -delete
fi
# off-site (opcional). Configurado = obrigatório: se BACKUP_RCLONE_REMOTE está definido e a cópia não
# acontece, é falha — antes o script pulava calado quando faltava o rclone e dizia "backup.ok", e a
# única cópia continuava no mesmo disco do banco (lição do v1: 910 prontuários numa cópia única).
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.offsite_failed\",\"reason\":\"rclone ausente\"}"
    exit 5
  fi
  if ! rclone copy "$OUT" "$BACKUP_RCLONE_REMOTE" || ! rclone copy "$OUT.sha256" "$BACKUP_RCLONE_REMOTE"; then
    echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.offsite_failed\",\"reason\":\"rclone copy falhou\",\"remote\":\"$BACKUP_RCLONE_REMOTE\"}"
    exit 6
  fi
  echo "{\"ts\":\"$(date -u +%FT%TZ)\",\"msg\":\"backup.offsite_ok\",\"remote\":\"$BACKUP_RCLONE_REMOTE\"}"
  if [ -n "$UP_OUT" ]; then rclone copy "$UP_OUT" "$BACKUP_RCLONE_REMOTE" && rclone copy "$UP_OUT.sha256" "$BACKUP_RCLONE_REMOTE" || { echo '{"msg":"backup.offsite_failed","reason":"uploads"}'; exit 6; }; fi
fi
# Sucesso: só depois de tudo (dump, anexos e off-site).
DONE="$(date -u +%FT%TZ)"
echo "$DONE" > "$DIR/.last_ok"
# No banco, para a vigia do scheduler. Falhar aqui não desfaz o backup, que já está salvo: só fica
# no log, com o motivo, e a vigia alerta se o registro não vier.
if ERR="$(psql -v ON_ERROR_STOP=1 -qAt -c "insert into system_state (key, value, updated_at) values ('backup.last_ok_at', to_jsonb('$DONE'::text), now()) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at" 2>&1 >/dev/null)"; then
  echo "{\"ts\":\"$DONE\",\"msg\":\"backup.recorded\"}"
else
  REASON="$(printf '%s' "$ERR" | tail -n 1 | tr -d '"\\' | cut -c1-200)"
  echo "{\"ts\":\"$DONE\",\"msg\":\"backup.record_failed\",\"reason\":\"$REASON\"}"
fi
