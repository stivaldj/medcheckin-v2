import {
  loadConfig,
  createDb,
  createWebPushNotifier,
  createSmtpMailer,
  runCycle,
  logger,
  startHealthServer,
} from '@medcheckin/core';

/**
 * Scheduler: um ciclo (planner → expire → dispatch → intakes → alarmes → alertas 1×/h) a cada
 * SCHEDULER_INTERVAL_MS (default 60 s). `--once` roda um ciclo e sai. Fail-closed: sem DATABASE_URL
 * ou VAPID_* não sobe. Nunca sobrepõe ciclos.
 */
const cfg = loadConfig(process.env);
const db = createDb(cfg.databaseUrl);
const notifier = createWebPushNotifier(
  {
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  },
  db,
);
// Aviso de alerta à médica por e-mail: sem SMTP o scheduler sobe assim mesmo (o alerta segue no
// app), mas diz no log que o aviso está desligado.
const mailer =
  process.env.SMTP_HOST && process.env.EMAIL_FROM ? createSmtpMailer(process.env) : null;
if (!mailer) logger.warn('alert_notice.disabled', { reason: 'SMTP_HOST/EMAIL_FROM ausentes' });
const appBaseUrl = process.env.APP_BASE_URL || '';
if (mailer && !appBaseUrl)
  logger.warn('alert_notice.no_base_url', {
    reason: 'APP_BASE_URL ausente: link do e-mail sai relativo',
  });
const intervalMs = Number(process.env.SCHEDULER_INTERVAL_MS || 60_000);

// Vigia do backup (BACKUP_WATCH=1 no compose de produção): e-mail para ALERT_EMAIL quando passar
// BACKUP_ALERT_HOURS (36) sem backup bem-sucedido. Sem ALERT_EMAIL/SMTP, só registra no log.
let backupWatch = null;
if (process.env.BACKUP_WATCH === '1') {
  const to = process.env.ALERT_EMAIL || null;
  if (!to) logger.warn('backup.watch_no_recipient');
  const hours = Number(process.env.BACKUP_ALERT_HOURS || 36);
  backupWatch = {
    mailer: to ? mailer : null, // o mesmo SMTP do aviso de alerta
    to,
    alertHours: Number.isFinite(hours) && hours > 0 ? hours : 36,
    startedAt: new Date(), // carência de 2 h: o PC que volta de dias desligado ainda faz o catch-up
  };
}
const once = process.argv.includes('--once');

let running = false;
let stopping = false;
async function tick() {
  if (running) {
    logger.warn('scheduler.overlap_skipped');
    return null;
  }
  running = true;
  try {
    const summary = await runCycle(db, new Date(), {
      notifier,
      mailer,
      appBaseUrl,
      backupWatch,
    });
    return summary;
  } catch (err) {
    logger.error('scheduler.cycle_failed', { message: err?.message, name: err?.name });
    return null;
  } finally {
    running = false;
  }
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info('scheduler.stopping', { signal });
  clearInterval(timer);
  const wait = () => new Promise((r) => setTimeout(r, 200));
  while (running) await wait();
  if (health) await health.close();
  await db.destroy();
  process.exit(0);
}

let health = null;
if (!once)
  health = await startHealthServer(db, {
    port: Number(process.env.SCHEDULER_PORT || 3001),
    staleMinutes: 5,
  });
logger.info('scheduler.up', {
  intervalMs,
  once,
  notifier: notifier.kind,
  backupWatch: backupWatch
    ? { to_set: Boolean(backupWatch.to), mailer: Boolean(backupWatch.mailer) }
    : null,
  healthPort: health?.port ?? null,
});
const first = await tick();
if (once) {
  console.log(JSON.stringify({ once: true, summary: first }));
  await db.destroy();
  process.exit(first ? 0 : 1);
}
const timer = setInterval(tick, intervalMs);
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => {
  logger.error('scheduler.unhandled_rejection', { message: err?.message ?? String(err) });
});
