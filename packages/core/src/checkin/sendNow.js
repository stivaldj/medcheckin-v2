import { DateTime } from 'luxon';
import { toDT } from '../time.js';
import { AuthError } from '../auth/tokens.js';
import { requirePatientInClinic, logAccess } from '../auth/access.js';
import { ValidationError } from '../errors.js';
import { logger } from '../logger.js';

/**
 * D42 — "Enviar check-in agora": a médica pede, o scheduler envia no próximo ciclo (≤ 1 min; a
 * chave VAPID privada só existe lá). Respeita o horário de silêncio do paciente.
 *
 * - Check-in de hoje ainda não enviado → antecipa (`next_attempt_at = agora`); não cria outro.
 * - Check-in de hoje já enviado e aberto → recusa (409): o paciente já tem o que responder.
 * - Nenhum hoje, ou o de hoje já concluído/expirado → cria um novo com `scheduled_for = agora`.
 */
export async function sendCheckinNow(db, session, patientId, now) {
  if (!session || session.kind !== 'user')
    throw new AuthError('unauthenticated', 'Sessão da clínica necessária.');
  const patient = await requirePatientInClinic(db, session, patientId);
  if (patient.status !== 'active')
    throw new ValidationError('Só paciente em acompanhamento ativo recebe check-in.', 'status', {
      status: 409,
    });
  const nowDT = toDT(now);
  const nowJs = nowDT.toJSDate();
  const episode = await db('episodes')
    .where({ patient_id: patientId })
    .whereNull('ended_at')
    .orderBy('started_at', 'desc')
    .first();
  if (!episode)
    throw new ValidationError('Paciente sem acompanhamento configurado (episódio).', 'episode', {
      status: 409,
    });
  const [{ n }] = await db('respondents')
    .where({ patient_id: patientId, can_answer: true })
    .whereNotNull('accepted_at')
    .count('* as n');
  if (!Number(n))
    throw new ValidationError(
      'Ninguém aceitou o convite para responder ainda: não há a quem enviar.',
      'respondents',
      { status: 409 },
    );

  const local = nowDT.setZone(patient.timezone || 'UTC');
  const dayStart = local.startOf('day').toUTC().toJSDate();
  const dayEnd = local.endOf('day').toUTC().toJSDate();
  const today = await db('checkins')
    .where({ patient_id: patientId })
    .andWhere('scheduled_for', '>=', dayStart)
    .andWhere('scheduled_for', '<=', dayEnd)
    .orderBy('scheduled_for', 'desc');

  let result;
  const open = today.find((c) => c.status === 'sent' || c.status === 'in_progress');
  const pending = today.find((c) => c.status === 'pending');
  if (open) {
    const at = DateTime.fromJSDate(new Date(open.sent_at ?? open.scheduled_for))
      .setZone(patient.timezone || 'UTC')
      .toFormat('HH:mm');
    throw new ValidationError(
      `O check-in de hoje já foi enviado às ${at} e ainda está aberto.`,
      'checkin',
      { status: 409 },
    );
  } else if (pending) {
    await db('checkins')
      .where({ id: pending.id })
      .update({ next_attempt_at: nowJs, updated_at: db.fn.now() });
    result = { checkinId: pending.id, mode: 'antecipado' };
  } else {
    const [row] = await db('checkins')
      .insert({
        patient_id: patientId,
        episode_id: episode.id,
        scheduled_for: nowJs,
        next_attempt_at: nowJs,
        status: 'pending',
      })
      .returning('id');
    result = { checkinId: row.id, mode: 'novo' };
  }
  await logAccess(
    db,
    { session, patientId, route: '/api/patients/[id]/checkin-now', action: 'checkin.send_now' },
    now,
  );
  logger.info('checkin.send_now', { patient_id: patientId, ...result });
  return result;
}
