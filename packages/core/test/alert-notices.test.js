import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { DateTime } from 'luxon';
import { freshDb, seedFixture } from './helpers/db.js';
import { fakeMailer } from '../src/auth/mailer.js';
import {
  dispatchAlertNotices,
  getAlertNoticeSettings,
  saveAlertNoticeSettings,
  inNoticeWindow,
  ALERT_NOTICE_DEFAULTS,
} from '../src/alerts/notices.js';

// Seed: clínica em America/Cuiaba (UTC−4). Horários locais montados no dia de hoje.
const TODAY = DateTime.utc().setZone('America/Cuiaba').startOf('day');
const AT = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return TODAY.set({ hour: h, minute: m }).toUTC().toJSDate();
};
const minus = (d, h) => DateTime.fromJSDate(d).minus({ hours: h }).toJSDate();

describe('aviso de alerta à médica (spec 2026-12-04)', () => {
  let db, fx, session;
  const alert = (over = {}) => ({
    patient_id: fx.p1.id,
    code: `x:${Math.random()}`,
    severity: 'high',
    title: 'Dor: 9',
    context: '{}',
    status: 'open',
    first_seen_at: AT('09:00'),
    last_seen_at: AT('09:00'),
    created_at: AT('09:00'),
    ...over,
  });
  beforeAll(async () => {
    db = await freshDb();
    fx = await seedFixture(db);
    session = {
      kind: 'user',
      userId: fx.doctor.id,
      clinicId: fx.clinic.id,
      role: 'doctor',
      email: fx.doctor.email,
      name: 'Dra.',
    };
  });
  afterAll(async () => db.destroy());
  beforeEach(async () => {
    await db('alert_notice_settings').del();
    await db('alerts').del();
  });

  it('sem configuração: defaults (e-mail ligado, crítico + alto, 07:00–21:00)', async () => {
    expect(await getAlertNoticeSettings(db, fx.clinic.id)).toEqual(ALERT_NOTICE_DEFAULTS);
  });

  it('manda um e-mail só, sem nome nem valor clínico, e não repete no ciclo seguinte', async () => {
    await db('alerts').insert([
      alert({ severity: 'critical' }),
      alert({ severity: 'high' }),
      alert({ severity: 'medium' }),
    ]);
    const mailer = fakeMailer();
    const r = await dispatchAlertNotices(db, AT('09:05'), {
      mailer,
      appBaseUrl: 'https://app.test/',
    });
    expect(r).toMatchObject({ alerts: 2, emails: 1 });
    expect(mailer.sent).toHaveLength(1);
    const [m] = mailer.sent;
    expect(m.to).toBe(fx.doctor.email);
    expect(m.subject).toBe('MedCheck-in: 2 alertas novos (1 crítico, 1 alto)');
    expect(m.text).toContain('https://app.test/hoje');
    expect(m.text).not.toContain(fx.p1.name);
    expect(m.text).not.toContain('Dor');
    // médio fica sem aviso (fora do default)
    expect(await db('alerts').whereNull('notified_at').pluck('severity')).toEqual(['medium']);

    const again = await dispatchAlertNotices(db, AT('09:06'), { mailer });
    expect(again).toMatchObject({ alerts: 0, emails: 0 });
    expect(mailer.sent).toHaveLength(1);
  });

  it('fora do horário espera; na abertura sai num e-mail só', async () => {
    await db('alerts').insert([
      alert({ first_seen_at: AT('02:00') }),
      alert({ first_seen_at: AT('03:00') }),
    ]);
    const mailer = fakeMailer();
    expect(await dispatchAlertNotices(db, AT('06:59'), { mailer })).toMatchObject({ alerts: 0 });
    expect(mailer.sent).toHaveLength(0);
    expect(await dispatchAlertNotices(db, AT('07:00'), { mailer })).toMatchObject({ alerts: 2 });
    expect(mailer.sent).toHaveLength(1);
  });

  it('resolvido antes da janela, paciente não ativo ou alerta com mais de 24 h: sem aviso', async () => {
    await db('alerts').insert([
      alert({ status: 'resolved', resolved_at: AT('09:00') }),
      alert({ patient_id: fx.p2.id }),
      alert({ first_seen_at: minus(AT('09:00'), 25) }),
    ]);
    await db('patients').where({ id: fx.p2.id }).update({ status: 'paused' });
    const mailer = fakeMailer();
    expect(await dispatchAlertNotices(db, AT('09:05'), { mailer })).toMatchObject({ alerts: 0 });
    expect(mailer.sent).toHaveLength(0);
    await db('patients').where({ id: fx.p2.id }).update({ status: 'active' });
  });

  it('configuração da médica: só médio, janela que cruza a meia-noite; desligado não manda', async () => {
    await saveAlertNoticeSettings(db, session, {
      email_enabled: true,
      severities: ['medium'],
      window_start: '22:00',
      window_end: '06:00',
    });
    await db('alerts').insert([
      alert({ severity: 'high', first_seen_at: AT('05:00') }),
      alert({ severity: 'medium', first_seen_at: AT('05:00') }),
    ]);
    const mailer = fakeMailer();
    expect(await dispatchAlertNotices(db, AT('09:00'), { mailer })).toMatchObject({ alerts: 0 });
    expect(await dispatchAlertNotices(db, AT('05:30'), { mailer })).toMatchObject({ alerts: 1 });
    expect(mailer.sent[0].subject).toBe('MedCheck-in: 1 alerta novo (1 médio)');

    await saveAlertNoticeSettings(db, session, {
      email_enabled: false,
      severities: ['high'],
      window_start: '00:00',
      window_end: '00:00',
    });
    expect(await dispatchAlertNotices(db, AT('05:31'), { mailer })).toMatchObject({ alerts: 0 });
    expect(mailer.sent).toHaveLength(1);
  });

  it('falha no envio devolve o alerta para o ciclo seguinte', async () => {
    await db('alerts').insert(alert());
    const broken = {
      async sendMail() {
        throw new Error('smtp down');
      },
    };
    expect(await dispatchAlertNotices(db, AT('09:05'), { mailer: broken })).toMatchObject({
      alerts: 0,
      failed: 1,
    });
    expect(await db('alerts').whereNull('notified_at').count().first()).toMatchObject({ count: 1 });
    const mailer = fakeMailer();
    expect(await dispatchAlertNotices(db, AT('09:06'), { mailer })).toMatchObject({ alerts: 1 });
  });

  it('reconhecido ou silenciado não vira e-mail', async () => {
    const [silenced] = await db('alerts')
      .insert(alert({ code: 'side_effect' }))
      .returning('*');
    await db('alerts').insert(alert({ status: 'acknowledged' }));
    await db('alert_silences').insert({
      patient_id: silenced.patient_id,
      code: 'side_effect',
      until_at: AT('23:00'),
      created_by: fx.doctor.id,
    });
    const mailer = fakeMailer();
    expect(await dispatchAlertNotices(db, AT('09:05'), { mailer })).toMatchObject({ alerts: 0 });
    expect(mailer.sent).toHaveLength(0);
    await db('alert_silences').del();
  });

  it('sem mailer a fase é pulada', async () => {
    expect(await dispatchAlertNotices(db, AT('09:05'), {})).toEqual({ skipped: 'no_mailer' });
  });

  it('validação: gravidade desconhecida e horário fora de HH:MM são recusados', async () => {
    await expect(
      saveAlertNoticeSettings(db, session, {
        severities: ['low'],
        window_start: '07:00',
        window_end: '21:00',
      }),
    ).rejects.toThrow('gravidade');
    await expect(
      saveAlertNoticeSettings(db, session, {
        severities: ['high'],
        window_start: '7h',
        window_end: '21:00',
      }),
    ).rejects.toThrow('HH:MM');
  });

  it('janela: início igual ao fim é o dia todo', () => {
    const t = DateTime.fromISO('2026-12-04T03:00', { zone: 'America/Cuiaba' });
    expect(inNoticeWindow(t, '00:00', '00:00')).toBe(true);
    expect(inNoticeWindow(t, '07:00', '21:00')).toBe(false);
    expect(inNoticeWindow(t, '22:00', '06:00')).toBe(true);
  });
});
