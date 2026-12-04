import { toDT } from '../time.js';
import { AuthError, newToken } from '../auth/tokens.js';
import { logAccess } from '../auth/access.js';
import { logger } from '../logger.js';

/**
 * D41 — o respondente sai do acompanhamento pelo próprio app (revogação do consentimento).
 *
 * Numa transação: o aceite é desfeito (`accepted_at` null; scheduler, alarmes e testes de aviso só
 * falam com quem aceitou), o convite antigo morre (token novo), as inscrições de push e as sessões
 * dele são revogadas. Se não sobrou ninguém aceito, o paciente é pausado. A médica recebe um
 * alerta `opt_out` (alto — entra no aviso por e-mail padrão, mesmo com o paciente pausado). Nenhum dado é apagado: o prontuário
 * tem guarda obrigatória; apagar a identificação é a anonimização, feita pela médica.
 */
export async function optOutRespondent(db, session, now) {
  if (!session || session.kind !== 'respondent')
    throw new AuthError('unauthenticated', 'Sessão do respondente necessária.');
  const nowJs = toDT(now).toJSDate();
  const out = await db.transaction(async (trx) => {
    const r = await trx('respondents').where({ id: session.respondentId }).forUpdate().first();
    if (!r) throw new AuthError('not_found', 'Respondente não encontrado.');
    await trx('respondents').where({ id: r.id }).update({
      accepted_at: null,
      consent_revoked_at: nowJs,
      invite_token: newToken(),
      updated_at: trx.fn.now(),
    });
    await trx('push_subscriptions')
      .where({ respondent_id: r.id })
      .whereNull('revoked_at')
      .update({ revoked_at: nowJs });
    await trx('sessions')
      .where({ respondent_id: r.id })
      .whereNull('revoked_at')
      .update({ revoked_at: nowJs });

    const [{ n }] = await trx('respondents')
      .where({ patient_id: r.patient_id })
      .whereNotNull('accepted_at')
      .count('* as n');
    const paused =
      Number(n) === 0
        ? (await trx('patients')
            .where({ id: r.patient_id, status: 'active' })
            .update({ status: 'paused', updated_at: trx.fn.now() })) > 0
        : false;

    const context = JSON.stringify({ respondent_id: r.id, kind: r.kind, patient_paused: paused });
    const title =
      r.kind === 'patient'
        ? 'O paciente saiu do acompanhamento pelo app'
        : 'Um cuidador saiu do acompanhamento pelo app';
    const open = await trx('alerts')
      .where({ patient_id: r.patient_id, code: 'opt_out' })
      .whereNot('status', 'resolved')
      .first();
    if (open)
      await trx('alerts').where({ id: open.id }).update({ title, context, last_seen_at: nowJs });
    else
      await trx('alerts').insert({
        patient_id: r.patient_id,
        code: 'opt_out',
        severity: 'high',
        title,
        context,
        status: 'open',
        first_seen_at: nowJs,
        last_seen_at: nowJs,
        created_at: nowJs,
      });
    await logAccess(
      trx,
      { session, patientId: r.patient_id, route: '/api/p/opt-out', action: 'consent.revoke' },
      now,
    );
    return { patientId: r.patient_id, patientPaused: paused };
  });
  logger.info('consent.revoked', {
    respondent_id: session.respondentId,
    patient_id: out.patientId,
    patient_paused: out.patientPaused,
  });
  return out;
}
