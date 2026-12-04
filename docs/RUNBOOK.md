# RUNBOOK — MedCheck-in v2

## Componentes

| Processo                      | Comando                                                      | Precisa de                                                                |
| ----------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Web (UI médica + PWA + API)   | `npm run dev:web` / `next start`                             | `DATABASE_URL`, `APP_BASE_URL`, `SMTP_*`/`EMAIL_FROM`, `VAPID_PUBLIC_KEY` |
| Scheduler (ciclo a cada 60 s) | `npm run dev:scheduler` / `node apps/scheduler/src/index.js` | `DATABASE_URL`, `VAPID_*` (fail-closed)                                   |
| Postgres 16                   | `docker compose up -d db`                                    | `POSTGRES_PASSWORD`                                                       |
| Mailpit (dev)                 | `docker compose up -d mailpit`                               | —                                                                         |

Sem uma variável obrigatória o processo **não sobe** (é proposital).

## Subir do zero (dev)

```bash
cp .env.example .env               # preencha
docker compose up -d db mailpit
docker compose exec db createdb -U medcheckin medcheckin_test
npm ci && npm run migrate && npm run seed
npm run check && npm run test:e2e
npm run dev:web   # + npm run dev:scheduler em outro terminal
```

## Operações comuns

| Tarefa                               | Como                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aplicar migrations                   | **Produção:** automático — o serviço `migrate` do `docker-compose.prod.yml` roda a cada `up -d --build`, e `web`/`scheduler` só sobem se ele terminar bem (ver `docs/DEPLOY.md` §9). Conferir: `docker compose -p medcheckin -f docker-compose.prod.yml --env-file .env.prod logs migrate`. **Dev:** `npm run migrate` (idempotente). |
| Um ciclo do scheduler à mão          | `node apps/scheduler/src/index.js --once`                                                                                                                                                                                                                                                                                             |
| Ver saúde                            | `GET /api/health` (web + banco); `/hoje` mostra heartbeat do scheduler (vermelho > 10 min); `/configuracoes` mostra carimbos                                                                                                                                                                                                          |
| Reenviar link mágico                 | a médica pede em `/login`; e-mail em Mailpit (dev)                                                                                                                                                                                                                                                                                    |
| Convite do respondente               | página do paciente → "Copiar link" / "Novo link" (invalida o anterior)                                                                                                                                                                                                                                                                |
| Exportar dados de um paciente (LGPD) | página do paciente → "Exportar dados" (zip)                                                                                                                                                                                                                                                                                           |
| Anonimizar paciente                  | página do paciente → "Anonimizar" (motivo + nome) — irreversível                                                                                                                                                                                                                                                                      |
| Retenção                             | automática 1×/dia no scheduler; manual: `node -e "import('@medcheckin/core').then(async m=>{const db=m.createDb(process.env.DATABASE_URL);console.log(await m.applyRetention(db, new Date()));await db.destroy()})"` (rode dentro de `packages/core`)                                                                                 |
| Ver logs                             | stdout JSON (redigido); `LOG_LEVEL=debug                                                                                                                                                                                                                                                                                              | info | warn | error` |

## Sinais de problema e o que fazer

| Sinal                                         | Causa provável                                                                                      | Ação                                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/hoje` faixa vermelha "Scheduler parado"     | processo do scheduler caiu / sem VAPID / sem banco                                                  | ver logs do scheduler; `--once` para diagnosticar; reiniciar                                             |
| Alertas `delivery_failed` em vários pacientes | push service indisponível ou inscrições revogadas                                                   | verificar VAPID, `push_subscriptions.revoked_at`; pedir ao respondente para reativar notificações no app |
| Muitos "Não respondeu"                        | check-ins enviados mas sem push entregue (ver `notifications.failed_at`) ou pacientes sem inscrição | Configurações → coluna Push por respondente                                                              |
| E-mail de login não chega                     | SMTP mal configurado (`mail.sent` no log?)                                                          | testar SMTP; em dev abrir Mailpit :8025                                                                  |
| `403 forbidden_origin`                        | `APP_BASE_URL` diferente do domínio real                                                            | corrigir `APP_BASE_URL`                                                                                  |

## Backup / restore (produção)

- **Backup**: serviço `backup` do `docker-compose.prod.yml` roda `scripts/backup.sh` (cron `BACKUP_CRON`, default 03:15 UTC): `pg_dump -Fc` cifrado com `BACKUP_PASSPHRASE` (aes-256-cbc/pbkdf2) + `.sha256`, retenção `BACKUP_KEEP_DAYS` (14). Volume `backups`. Off-site opcional via `BACKUP_RCLONE_REMOTE`.
- **Catch-up**: `scripts/backup-guard.sh` roda 1 min depois de o container subir e de hora em hora (minuto 17). Se o último backup **bem-sucedido** (marcador `.last_ok` na pasta, tocado só no fim do `backup.sh`) tiver mais de `BACKUP_CATCHUP_HOURS` (20 h), faz um na hora. O dump em claro fica fora da pasta e some em qualquer falha; o cifrado é escrito como `.part` e só ganha o nome final inteiro. É o que cobre o dia em que o servidor estava desligado às 03:15. Log: `backup.catchup_run` / `backup.catchup_skip`; falha: `backup.failed`.
- **Conferir um arquivo**: o `.sha256` está no formato do `sha256sum` (`<hash>  <arquivo>`). Na pasta: `sha256sum -c medcheckin-<data>.dump.enc.sha256` → `OK`. Arquivos anteriores a 04/12/2026 trazem só o hash; o restore drill aceita os dois.
- **Alerta de backup atrasado**: ao terminar sem erro, o `backup.sh` grava `backup.last_ok_at` no `system_state` (`backup.recorded` no log). O scheduler confere 1×/h e, com mais de `BACKUP_ALERT_HOURS` (36 h) sem backup bem-sucedido, manda e-mail para `ALERT_EMAIL` pelo SMTP do app, repetindo a cada 24 h enquanto durar. Sem `ALERT_EMAIL` o atraso só aparece no log (`backup.stale`): confira no subir do scheduler que `backupWatch` mostra `to_set:true` e `mailer:true`. Recebeu o e-mail: `docker logs medcheckin-backup-1 --since 48h`, procure `backup.failed`/`backup.apk_retry`, corrija e rode `mc exec backup sh /usr/local/bin/backup-guard.sh --force`.
- **Restore drill (mensal, obrigatório)**: `docker compose -p medcheckin -f docker-compose.prod.yml --env-file .env.prod exec backup sh -c 'apk add --no-cache openssl >/dev/null; /usr/local/bin/restore-drill.sh'` → `RESTORE DRILL OK <hash>`. Falha se o sha256 do arquivo não confere, se a restauração falha ou se o conteúdo restaurado difere do banco atual (hash por tabela).
- **Restore de verdade** (incidente): parar `web` e `scheduler`; `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in <arquivo> -out /tmp/r.dump -pass env:BACKUP_PASSPHRASE`; `pg_restore --clean --if-exists --no-owner -d medcheckin /tmp/r.dump`; subir de novo; verificar `/api/health` e `/hoje`.
- Guarde `BACKUP_PASSPHRASE` fora da VPS (gerenciador de senhas da clínica).

## Deploy / atualização

Ver `docs/DEPLOY.md`. Health para monitor externo: `GET /api/health` (503 se banco fora **ou** scheduler parado > 10 min); scheduler interno: `:3001/health`.

## Incidente de segurança

Ver `docs/LGPD.md` → Incidentes. Primeiro passo: revogar sessões (`revokeAllForPrincipal`) e rotacionar convites.
