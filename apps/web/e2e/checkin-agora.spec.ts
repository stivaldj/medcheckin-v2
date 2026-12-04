import { test, expect } from '@playwright/test';
import { createDb, createPatient, type Session } from '@medcheckin/core';
import { loginAsDoctor } from './helpers';

/** D42 — "Enviar check-in agora": o primeiro clique enfileira; o segundo explica por que não. */
test.describe('enviar check-in agora', () => {
  test('enfileira e não duplica', async ({ page, context, baseURL }) => {
    await loginAsDoctor(context, baseURL!);
    const db = createDb(process.env.DATABASE_URL_TEST || process.env.DATABASE_URL!);
    let patientId: string | null = null;
    try {
      const user = await db('users').where({ email: 'medica@medcheckin.test' }).first();
      const doctor = {
        kind: 'user',
        sessionId: 'e2e',
        userId: user.id,
        clinicId: user.clinic_id,
        role: 'doctor',
        name: 'Dra.',
        email: user.email,
      } as Session;
      const { patient } = await createPatient(
        db,
        doctor,
        {
          name: 'Agora E2E',
          respondents: [{ kind: 'patient', name: 'Agora E2E' }],
          consent_version: 'v1',
        },
        new Date(),
      );
      patientId = patient.id;
      await db('respondents')
        .where({ patient_id: patient.id })
        .update({ accepted_at: new Date(), consent_version: 'v1' });
      const qs = await db('question_sets').first();
      await db('episodes').insert({
        patient_id: patient.id,
        kind: 'maintenance',
        started_at: new Date(),
        checkin_frequency: 'daily',
        question_set_id: qs.id,
      });

      await page.goto(`/pacientes/${patient.id}`);
      await page.getByTestId('checkin-now').click();
      await expect(page.getByTestId('checkin-now-ok')).toBeVisible();
      const rows = await db('checkins').where({ patient_id: patient.id });
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('pending');

      // simula o envio pelo scheduler; o segundo pedido explica por que não manda outro
      await db('checkins')
        .where({ id: rows[0].id })
        .update({ status: 'sent', sent_at: new Date() });
      await page.getByTestId('checkin-now').click();
      await expect(page.getByTestId('checkin-now-error')).toContainText('já foi enviado');
    } finally {
      if (patientId) await db('patients').where({ id: patientId }).del();
      await db.destroy();
    }
  });
});
