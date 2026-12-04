import { toDT } from '../time.js';
import { getSystemState, setSystemState } from '../scheduler/cycle.js';
import { logger } from '../logger.js';

/**
 * Vigia do backup. `scripts/backup.sh` grava `backup.last_ok_at` no system_state ao terminar sem
 * erro; aqui o scheduler confere, 1×/h, se o último backup bem-sucedido passou de `alertHours`
 * (default 36) e manda e-mail para `to`. Repete no máx. a cada `repeatHours` (24) enquanto durar.
 *
 * Sem nenhum backup registrado (deploy novo), conta a partir da primeira vigia (`backup.watch_since`)
 * para não alarmar na largada. Com `startedAt` (subida do scheduler), espera `graceHours` (2 h)
 * antes de alertar: o PC que volta de dias desligado ainda vai fazer o catch-up. Falha de SMTP não
 * derruba o ciclo: volta `error` e tenta de novo.
 */
export const BACKUP_KEYS = {
  lastOk: 'backup.last_ok_at',
  watchSince: 'backup.watch_since',
  alertSentAt: 'backup.alert_sent_at',
};

export async function checkBackupFreshness(
  db,
  now,
  {
    mailer = null,
    to = null,
    alertHours = 36,
    repeatHours = 24,
    startedAt = null,
    graceHours = 2,
  } = {},
) {
  const nowDT = toDT(now);
  const limit = Number(alertHours);
  alertHours = Number.isFinite(limit) && limit > 0 ? limit : 36;
  const state = await getSystemState(db);
  const lastOk = state[BACKUP_KEYS.lastOk] ?? null;
  const since = state[BACKUP_KEYS.watchSince] ?? null;
  if (!lastOk && !since) {
    await setSystemState(db, BACKUP_KEYS.watchSince, nowDT.toUTC().toISO());
    return { status: 'starting', hours: 0, alerted: false };
  }
  const ref = toDT(new Date(lastOk ?? since));
  const hours = Number(nowDT.diff(ref, 'hours').hours.toFixed(1));
  if (hours < alertHours) {
    if (state[BACKUP_KEYS.alertSentAt]) {
      await db('system_state').where({ key: BACKUP_KEYS.alertSentAt }).del();
    }
    return { status: 'ok', hours, alerted: false };
  }

  logger.warn('backup.stale', { last_ok_at: lastOk, hours, alert_hours: alertHours });
  if (startedAt && nowDT.diff(toDT(startedAt), 'hours').hours < graceHours) {
    return { status: 'stale', hours, alerted: false, reason: 'grace' };
  }
  if (!mailer || !to) return { status: 'stale', hours, alerted: false, reason: 'no_recipient' };
  const sentRaw = state[BACKUP_KEYS.alertSentAt];
  if (sentRaw && nowDT.diff(toDT(new Date(sentRaw)), 'hours').hours < repeatHours) {
    return { status: 'stale', hours, alerted: false, reason: 'already_alerted' };
  }
  const desde = lastOk
    ? `O último backup bem-sucedido foi em ${lastOk} (há ${hours} h).`
    : `Nenhum backup bem-sucedido registrado desde ${since} (há ${hours} h).`;
  try {
    await mailer.sendMail({
      to,
      subject: `[MedCheck-in] Backup atrasado: ${Math.floor(hours)} h sem backup`,
      text:
        `${desde}\n\n` +
        `O backup roda 1×/dia (BACKUP_CRON, padrão 03:15 UTC) e, se o servidor estava desligado,\n` +
        `recupera ao subir e de hora em hora.\n` +
        `Passar de ${alertHours} h quer dizer que ele está falhando com o sistema no ar.\n\n` +
        `Veja o log: docker logs medcheckin-backup-1 (docs/RUNBOOK.md, "Backup / restore").\n` +
        `Este aviso se repete a cada ${repeatHours} h enquanto o atraso durar.`,
    });
  } catch (err) {
    logger.error('backup.alert_failed', { message: err?.message });
    return { status: 'stale', hours, alerted: false, error: err?.message ?? String(err) };
  }
  await setSystemState(db, BACKUP_KEYS.alertSentAt, nowDT.toUTC().toISO());
  logger.info('backup.alert_sent', { hours, to_domain: String(to).split('@')[1] });
  return { status: 'stale', hours, alerted: true };
}
