import { toDT } from '../time.js';
import { inQuietHours } from '../scheduler/next-run.js';
import { ValidationError } from '../errors.js';
import { logger } from '../logger.js';

/**
 * Aviso de alerta à médica fora da tela (spec 2026-12-04). E-mail sem nome de paciente nem valor
 * clínico: só quantos alertas novos, de que gravidade, e o link para Hoje.
 */
export const SEVERITIES = ['critical', 'high', 'medium'];
export const ALERT_NOTICE_DEFAULTS = Object.freeze({
  email_enabled: true,
  severities: ['critical', 'high'],
  window_start: '07:00',
  window_end: '21:00',
});
/** Alerta mais velho que isso nunca é avisado (trocar a configuração não despeja histórico). */
const MAX_AGE_HOURS = 24;
const LABEL = { critical: 'crítico', high: 'alto', medium: 'médio' };
const LABEL_PLURAL = { critical: 'críticos', high: 'altos', medium: 'médios' };
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalize(row) {
  if (!row) return { ...ALERT_NOTICE_DEFAULTS, severities: [...ALERT_NOTICE_DEFAULTS.severities] };
  return {
    email_enabled: !!row.email_enabled,
    severities: SEVERITIES.filter((s) => (row.severities ?? []).includes(s)),
    window_start: row.window_start,
    window_end: row.window_end,
  };
}

export async function getAlertNoticeSettings(db, clinicId) {
  return normalize(await db('alert_notice_settings').where({ clinic_id: clinicId }).first());
}

export async function saveAlertNoticeSettings(db, session, input) {
  const s = {
    email_enabled: input?.email_enabled !== false && input?.email_enabled !== 'false',
    severities: Array.isArray(input?.severities) ? input.severities : [],
    window_start: String(input?.window_start ?? ''),
    window_end: String(input?.window_end ?? ''),
  };
  if (s.severities.some((x) => !SEVERITIES.includes(x)))
    throw new ValidationError('gravidade inválida', 'severities');
  if (!HM.test(s.window_start) || !HM.test(s.window_end))
    throw new ValidationError('horário no formato HH:MM', 'window_start');
  const row = {
    clinic_id: session.clinicId,
    email_enabled: s.email_enabled,
    severities: SEVERITIES.filter((x) => s.severities.includes(x)),
    window_start: s.window_start,
    window_end: s.window_end,
    updated_by: session.userId,
    updated_at: db.fn.now(),
  };
  await db('alert_notice_settings').insert(row).onConflict('clinic_id').merge();
  return getAlertNoticeSettings(db, session.clinicId);
}

/** Dentro da janela de aviso? Início igual ao fim = o dia todo. */
export function inNoticeWindow(localDt, start, end) {
  if (start === end) return true;
  return inQuietHours(localDt, start, end);
}

function compose(counts, appBaseUrl) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const parts = SEVERITIES.filter((s) => counts[s]).map(
    (s) => `${counts[s]} ${counts[s] === 1 ? LABEL[s] : LABEL_PLURAL[s]}`,
  );
  const subject = `MedCheck-in: ${total} ${total === 1 ? 'alerta novo' : 'alertas novos'} (${parts.join(', ')})`;
  const link = `${String(appBaseUrl || '').replace(/\/$/, '')}/hoje`;
  const text = [
    `${total === 1 ? 'Há 1 alerta novo' : `Há ${total} alertas novos`} de paciente: ${parts.join(', ')}.`,
    '',
    `Veja no app: ${link}`,
    '',
    'Por segurança este e-mail não traz nome de paciente nem dado clínico.',
    'Quais alertas avisam e em que horário: Configurações → Avisos de alerta.',
  ].join('\n');
  return { subject, text };
}

/**
 * Uma passada: por clínica com aviso ligado e dentro da janela, reivindica os alertas novos e
 * manda um e-mail a cada médica. Idempotente (o claim por `notified_at is null` garante que o
 * mesmo alerta não sai duas vezes). Falha no envio devolve o claim para o ciclo seguinte.
 */
export async function dispatchAlertNotices(db, now, { mailer, appBaseUrl } = {}) {
  if (!mailer) return { skipped: 'no_mailer' };
  const nowDT = toDT(now);
  const since = nowDT.minus({ hours: MAX_AGE_HOURS }).toJSDate();
  const clinics = await db('clinics').select('id', 'timezone');
  const out = { clinics: 0, alerts: 0, emails: 0, failed: 0 };
  for (const c of clinics) {
    const cfg = await getAlertNoticeSettings(db, c.id);
    if (!cfg.email_enabled || !cfg.severities.length) continue;
    if (!inNoticeWindow(nowDT.setZone(c.timezone), cfg.window_start, cfg.window_end)) continue;
    const doctors = await db('users').where({ clinic_id: c.id, role: 'doctor' }).select('email');
    if (!doctors.length) continue;

    const claimed = await db('alerts')
      .whereNull('notified_at')
      // só o que a médica ainda não viu: reconhecido (acknowledged) ou resolvido não avisa
      .where('status', 'open')
      .whereIn('severity', cfg.severities)
      .andWhere('first_seen_at', '>=', since)
      // paciente ativo; a saída pelo app (opt_out, D41) avisa mesmo com o paciente já pausado
      .where((q) =>
        q
          .whereIn(
            'patient_id',
            db('patients').where({ clinic_id: c.id, status: 'active' }).select('id'),
          )
          .orWhere((q2) =>
            q2
              .where('code', 'opt_out')
              .whereIn(
                'patient_id',
                db('patients').where({ clinic_id: c.id, status: 'paused' }).select('id'),
              ),
          ),
      )
      // silenciado no app (do código ou do paciente todo) não vira e-mail
      .whereNotExists(
        db('alert_silences as s')
          .whereRaw('s.patient_id = alerts.patient_id')
          .andWhere((q) => q.whereNull('s.code').orWhereRaw('s.code = alerts.code'))
          .andWhere('s.until_at', '>', nowDT.toJSDate())
          .select(db.raw('1')),
      )
      .update({ notified_at: nowDT.toJSDate() })
      .returning(['id', 'severity']);
    if (!claimed.length) continue;

    const counts = {};
    for (const a of claimed) counts[a.severity] = (counts[a.severity] ?? 0) + 1;
    const { subject, text } = compose(counts, appBaseUrl);
    let sent = 0;
    for (const d of doctors) {
      try {
        await mailer.sendMail({ to: d.email, subject, text });
        sent += 1;
      } catch (err) {
        logger.warn('alert_notice.failed', {
          clinic_id: c.id,
          to_domain: String(d.email).split('@')[1],
          message: String(err?.message || err).slice(0, 120),
        });
      }
    }
    // Pelo menos uma médica recebeu: o alerta conta como avisado (at-most-once por médica;
    // quem teve falha de SMTP vê no app e no log `alert_notice.failed`). Ninguém recebeu: volta.
    if (!sent) {
      // ninguém recebeu: devolve para tentar no próximo ciclo
      await db('alerts')
        .whereIn(
          'id',
          claimed.map((a) => a.id),
        )
        .update({ notified_at: null });
      out.failed += claimed.length;
      continue;
    }
    out.clinics += 1;
    out.alerts += claimed.length;
    out.emails += sent;
    logger.info('alert_notice.sent', { clinic_id: c.id, alerts: claimed.length, emails: sent });
  }
  return out;
}
