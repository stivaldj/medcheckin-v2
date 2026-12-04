import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { freshDb, seedFixture } from './helpers/db.js';
import { optOutRespondent } from '../src/lgpd/optOut.js';
import { createSession, getSession } from '../src/auth/session.js';
import { acceptInvite } from '../src/auth/invite.js';

const NOW = new Date();
const rSession = (r, clinicId) => ({
  kind: 'respondent',
  sessionId: 't',
  respondentId: r.id,
  patientId: r.patient_id,
  clinicId,
});

/** D41 — sair do acompanhamento pelo app. */
describe('opt-out do respondente', () => {
  let db, fx;
  beforeAll(async () => {
    db = await freshDb();
    fx = await seedFixture(db);
  });
  afterAll(async () => db.destroy());

  it('desfaz o aceite, mata convite/sessões/push, pausa o paciente sem ninguém aceito e alerta a médica', async () => {
    const r = await db('respondents').where({ id: fx.r1.id }).first();
    expect(r.accepted_at).not.toBeNull();
    const { sessionToken } = await createSession(
      db,
      { respondentId: r.id, clinicId: fx.clinic.id },
      NOW,
    );
    await db('push_subscriptions').insert({
      respondent_id: r.id,
      endpoint: 'https://push.example/optout-1',
      keys: JSON.stringify({ p256dh: 'x', auth: 'y' }),
    });

    const out = await optOutRespondent(db, rSession(r, fx.clinic.id), NOW);
    expect(out).toEqual({ patientId: fx.p1.id, patientPaused: true });

    const after = await db('respondents').where({ id: r.id }).first();
    expect(after.accepted_at).toBeNull();
    expect(after.consent_revoked_at).not.toBeNull();
    expect(after.consent_version).toBe(r.consent_version); // histórico do termo fica
    expect(after.invite_token).not.toBe(r.invite_token);
    expect(await getSession(db, sessionToken, NOW)).toBeNull();
    expect(
      await db('push_subscriptions').where({ respondent_id: r.id }).whereNull('revoked_at'),
    ).toHaveLength(0);
    expect((await db('patients').where({ id: fx.p1.id }).first()).status).toBe('paused');
    const [alert] = await db('alerts').where({ patient_id: fx.p1.id, code: 'opt_out' });
    expect(alert).toMatchObject({ severity: 'high', status: 'open' });
    expect(alert.context).toMatchObject({ kind: 'patient', patient_paused: true });
    expect(
      await db('access_audit').where({ action: 'consent.revoke', respondent_id: r.id }),
    ).toHaveLength(1);

    // a médica recebe o e-mail mesmo com o paciente pausado
    const { dispatchAlertNotices } = await import('../src/alerts/notices.js');
    const { fakeMailer } = await import('../src/auth/mailer.js');
    const mailer = fakeMailer();
    await db('alert_notice_settings').insert({
      clinic_id: fx.clinic.id,
      email_enabled: true,
      severities: ['high'],
      window_start: '00:00',
      window_end: '00:00',
    });
    expect(await dispatchAlertNotices(db, NOW, { mailer })).toMatchObject({ alerts: 1 });
    expect(mailer.sent[0].subject).toContain('1 alto');

    // o link antigo não entra mais
    await expect(
      acceptInvite(db, { inviteToken: r.invite_token, consentVersion: 'v1' }, NOW),
    ).rejects.toMatchObject({ code: 'invalid_token' });
    // o link novo exige novo aceite do termo
    await expect(acceptInvite(db, { inviteToken: after.invite_token }, NOW)).rejects.toMatchObject({
      code: 'consent_required',
    });
  });

  it('com outro respondente ainda aceito, o paciente continua ativo', async () => {
    const p2 = await db('patients').where({ id: fx.p2.id }).first();
    expect(p2.status).toBe('active');
    // seed: só a cuidadora aceitou; o paciente (celular compartilhado) passa a aceitar também
    await db('respondents')
      .where({ id: fx.r2p.id })
      .update({ accepted_at: NOW, consent_version: 'v1' });
    const accepted = await db('respondents')
      .where({ patient_id: fx.p2.id })
      .whereNotNull('accepted_at')
      .orderBy('kind');
    expect(accepted).toHaveLength(2);
    const out = await optOutRespondent(db, rSession(accepted[0], fx.clinic.id), NOW);
    expect(out.patientPaused).toBe(false);
    expect((await db('patients').where({ id: fx.p2.id }).first()).status).toBe('active');
  });

  it('médica não usa a rota do respondente', async () => {
    await expect(
      optOutRespondent(db, { kind: 'user', userId: fx.doctor.id, clinicId: fx.clinic.id }, NOW),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
