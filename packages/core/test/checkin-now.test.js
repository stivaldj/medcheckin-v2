import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { DateTime } from 'luxon';
import { freshDb, seedFixture, fakeNotifier } from './helpers/db.js';
import { sendCheckinNow } from '../src/checkin/sendNow.js';
import { dispatchDueCheckins } from '../src/checkin/engine.js';

// meio-dia em Cuiabá: fora do horário de silêncio do seed
const NOW = DateTime.utc()
  .setZone('America/Cuiaba')
  .set({ hour: 12, minute: 0 })
  .toUTC()
  .toJSDate();
const at = (h) =>
  DateTime.fromJSDate(NOW).setZone('America/Cuiaba').set({ hour: h, minute: 0 }).toUTC().toJSDate();

/** D42 — enviar check-in agora. */
describe('enviar check-in agora', () => {
  let db, fx, doctor;
  beforeAll(async () => {
    db = await freshDb();
    fx = await seedFixture(db);
    doctor = { kind: 'user', userId: fx.doctor.id, clinicId: fx.clinic.id, role: 'doctor' };
  });
  afterAll(async () => db.destroy());
  beforeEach(async () => {
    await db('notifications').del();
    await db('checkins').del();
    await db('patients').update({ status: 'active' });
  });

  it('sem check-in hoje: cria um e o próximo ciclo envia', async () => {
    const r = await sendCheckinNow(db, doctor, fx.p1.id, NOW);
    expect(r.mode).toBe('novo');
    const notifier = fakeNotifier();
    const d = await dispatchDueCheckins(db, NOW, { notifier });
    expect(d.sent).toBe(1);
    expect((await db('checkins').where({ id: r.checkinId }).first()).status).toBe('sent');
    expect(
      await db('access_audit').where({ action: 'checkin.send_now', patient_id: fx.p1.id }),
    ).not.toHaveLength(0);
  });

  it('check-in de hoje ainda não enviado (mais tarde): antecipa, não cria outro', async () => {
    const [ck] = await db('checkins')
      .insert({
        patient_id: fx.p1.id,
        episode_id: fx.ep1.id,
        scheduled_for: at(20),
        next_attempt_at: at(20),
        status: 'pending',
      })
      .returning('id');
    const r = await sendCheckinNow(db, doctor, fx.p1.id, NOW);
    expect(r).toEqual({ checkinId: ck.id, mode: 'antecipado' });
    expect(await db('checkins').where({ patient_id: fx.p1.id })).toHaveLength(1);
    const d = await dispatchDueCheckins(db, NOW, { notifier: fakeNotifier() });
    expect(d.sent).toBe(1);
  });

  it('check-in de hoje já enviado e aberto: recusa com 409', async () => {
    await db('checkins').insert({
      patient_id: fx.p1.id,
      episode_id: fx.ep1.id,
      scheduled_for: at(9),
      sent_at: at(9),
      status: 'sent',
    });
    await expect(sendCheckinNow(db, doctor, fx.p1.id, NOW)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/já foi enviado às 09:00/),
    });
  });

  it('o de hoje já concluído: cria outro (consulta, reavaliação)', async () => {
    await db('checkins').insert({
      patient_id: fx.p1.id,
      episode_id: fx.ep1.id,
      scheduled_for: at(9),
      completed_at: at(10),
      status: 'completed',
    });
    expect((await sendCheckinNow(db, doctor, fx.p1.id, NOW)).mode).toBe('novo');
  });

  it('paciente pausado ou de outra clínica: recusa', async () => {
    await db('patients').where({ id: fx.p1.id }).update({ status: 'paused' });
    await expect(sendCheckinNow(db, doctor, fx.p1.id, NOW)).rejects.toMatchObject({ status: 409 });
    await expect(
      sendCheckinNow(
        db,
        { ...doctor, clinicId: '00000000-0000-0000-0000-000000000000' },
        fx.p2.id,
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('ninguém aceitou o convite: recusa', async () => {
    await db('respondents').where({ patient_id: fx.p1.id }).update({ accepted_at: null });
    await expect(sendCheckinNow(db, doctor, fx.p1.id, NOW)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/Ninguém aceitou/),
    });
  });
});
