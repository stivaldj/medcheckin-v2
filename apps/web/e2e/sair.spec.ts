import { test, expect } from '@playwright/test';
import { createDb, createPatient, type Session } from '@medcheckin/core';

/** D41 — o respondente sai do acompanhamento pelo próprio app; a médica vê o alerta. */
test.describe('sair do acompanhamento', () => {
  test('aceita convite → Sair → confirma → sessão encerrada, paciente pausado, alerta', async ({
    page,
  }) => {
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
      const { patient: p } = await createPatient(
        db,
        doctor,
        {
          name: 'Saída E2E',
          respondents: [{ kind: 'patient', name: 'Saída E2E' }],
          consent_version: 'v1',
        },
        new Date(),
      );
      patientId = p.id;
      const r = await db('respondents').where({ patient_id: p.id }).first();

      await page.goto(`/p/convite/${r.invite_token}`);
      await page.getByTestId('setup-start').click();
      await page.getByTestId('agree').click();
      await page.getByTestId('accept').click();
      await page.getByTestId('setup-later').click();
      await expect(page).toHaveURL(/\/p\/hoje$/);

      await page.getByTestId('opt-out-link').click();
      await expect(page).toHaveURL(/\/p\/sair$/);
      await expect(page.getByTestId('opt-out-submit')).toBeDisabled();
      await page.getByTestId('opt-out-confirm').click();
      await page.getByTestId('opt-out-submit').click();
      await expect(page.getByTestId('opt-out-done')).toBeVisible();

      await page.goto('/p/hoje');
      await expect(page.getByTestId('no-session')).toBeVisible();
      expect((await db('patients').where({ id: p.id }).first()).status).toBe('paused');
      expect(await db('alerts').where({ patient_id: p.id, code: 'opt_out' })).toHaveLength(1);
    } finally {
      if (patientId) {
        await db('alerts').where({ patient_id: patientId }).del();
        await db('patients').where({ id: patientId }).del();
      }
      await db.destroy();
    }
  });
});
