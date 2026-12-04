import { DateTime } from 'luxon';
import { toDT } from '../time.js';
import { AuthError } from '../auth/tokens.js';
import { requirePatientInClinic, logAccess } from '../auth/access.js';
import { ValidationError } from '../errors.js';
import { inQuietHours, shiftOutOfQuietHours, planFromEpisode } from '../scheduler/next-run.js';
import { todaySlotFor } from '../scheduler/planner.js';
import { logger } from '../logger.js';

const conflict = (message, field) => new ValidationError(message, field, { status: 409 });

/**
 * D42 — "Enviar check-in agora": a médica pede, o scheduler envia no próximo ciclo (≤ 1 min; a
 * chave VAPID privada só existe lá).
 *
 * - No horário de silêncio do paciente → recusa (409) dizendo quando sairia: um check-in criado à
 *   noite seria entregue de manhã junto com o do dia.
 * - Garante antes o check-in de hoje do plano (mesma regra e unique do planner), para o planner
 *   não criar um segundo depois.
 * - Check-in de hoje ainda não enviado → antecipa (`next_attempt_at = agora`); não cria outro.
 * - Já enviado e aberto → recusa (409) com o horário.
 * - Hoje não é dia de check-in, ou o de hoje já foi concluído/expirou → cria um novo agora.
 *
 * Tudo sob trava por paciente (advisory lock): dois pedidos simultâneos não criam dois.
 */
export async function sendCheckinNow(db, session, patientId, now) {
  if (!session || session.kind !== 'user')
    throw new AuthError('unauthenticated', 'Sessão da clínica necessária.');
  const patient = await requirePatientInClinic(db, session, patientId);
  if (patient.status !== 'active')
    throw conflict('Só paciente em acompanhamento ativo recebe check-in.', 'status');
  const nowDT = toDT(now);
  const nowJs = nowDT.toJSDate();
  const tz = patient.timezone || 'UTC';

  const result = await db.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`checkin-now:${patientId}`]);
    const episode = await trx('episodes')
      .where({ patient_id: patientId })
      .whereNull('ended_at')
      .orderBy('started_at', 'desc')
      .first();
    if (!episode) throw conflict('Paciente sem acompanhamento configurado (episódio).', 'episode');
    const [{ n }] = await trx('respondents')
      .where({ patient_id: patientId, can_answer: true })
      .whereNotNull('accepted_at')
      .count('* as n');
    if (!Number(n))
      throw conflict(
        'Ninguém aceitou o convite para responder ainda: não há a quem enviar.',
        'respondents',
      );

    const plan = planFromEpisode(episode, patient);
    const local = nowDT.setZone(tz);
    if (inQuietHours(local, plan.quietStart, plan.quietEnd)) {
      const sai = shiftOutOfQuietHours(local, plan.quietStart, plan.quietEnd).toFormat('HH:mm');
      throw conflict(
        `Agora é o horário de silêncio do paciente (${plan.quietStart}–${plan.quietEnd}): o envio só sairia às ${sai}. Tente fora desse horário.`,
        'quiet_hours',
      );
    }

    const slot = todaySlotFor({ ...episode, ...patient }, nowDT);
    if (slot)
      await trx('checkins')
        .insert({
          patient_id: patientId,
          episode_id: episode.id,
          scheduled_for: slot,
          next_attempt_at: slot,
          status: 'pending',
        })
        .onConflict(['patient_id', 'scheduled_for'])
        .ignore();

    const dayStart = local.startOf('day').toUTC().toJSDate();
    const nextDay = local.startOf('day').plus({ days: 1 }).toUTC().toJSDate();
    const today = await trx('checkins')
      .where({ patient_id: patientId })
      .andWhere('scheduled_for', '>=', dayStart)
      .andWhere('scheduled_for', '<', nextDay)
      .orderBy('scheduled_for', 'desc');
    const open = today.find((c) => c.status === 'sent' || c.status === 'in_progress');
    const pending = today.find((c) => c.status === 'pending');
    if (open) {
      const at = DateTime.fromJSDate(new Date(open.sent_at ?? open.scheduled_for))
        .setZone(tz)
        .toFormat('HH:mm');
      throw conflict(`O check-in de hoje já foi enviado às ${at} e ainda está aberto.`, 'checkin');
    }
    if (pending) {
      await trx('checkins')
        .where({ id: pending.id })
        .update({ next_attempt_at: nowJs, updated_at: trx.fn.now() });
      return { checkinId: pending.id, mode: 'antecipado' };
    }
    const [row] = await trx('checkins')
      .insert({
        patient_id: patientId,
        episode_id: episode.id,
        scheduled_for: nowJs,
        next_attempt_at: nowJs,
        status: 'pending',
      })
      .returning('id');
    return { checkinId: row.id, mode: 'novo' };
  });
  await logAccess(
    db,
    { session, patientId, route: '/api/patients/[id]/checkin-now', action: 'checkin.send_now' },
    now,
  );
  logger.info('checkin.send_now', { patient_id: patientId, ...result });
  return result;
}
