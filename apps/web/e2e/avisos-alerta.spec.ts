import { test, expect } from '@playwright/test';
import { createDb } from '@medcheckin/core';
import { loginAsDoctor } from './helpers';

/** D40 — a médica escolhe quais alertas viram e-mail e em que horário; a escolha persiste. */
test.describe('avisos de alerta', () => {
  test('mudar gravidades e horário, salvar, recarregar', async ({ page, context, baseURL }) => {
    await loginAsDoctor(context, baseURL!);
    const db = createDb(process.env.DATABASE_URL_TEST || process.env.DATABASE_URL!);
    try {
      await page.goto('/configuracoes');
      const card = page.getByTestId('alert-notices-card');
      await expect(card.getByTestId('notice-sev-high')).toBeChecked();
      await expect(card.getByTestId('notice-sev-medium')).not.toBeChecked();

      await card.getByTestId('notice-sev-high').click();
      await card.getByTestId('notice-sev-medium').click();
      await card.getByTestId('notice-start').fill('08:30');
      await card.getByTestId('notice-save').click();
      await expect(card.getByTestId('notice-saved')).toBeVisible();

      await page.reload();
      await expect(card.getByTestId('notice-sev-high')).not.toBeChecked();
      await expect(card.getByTestId('notice-sev-medium')).toBeChecked();
      await expect(card.getByTestId('notice-start')).toHaveValue('08:30');
    } finally {
      // volta ao default para não vazar para outros specs (banco compartilhado, workers=1)
      await db('alert_notice_settings').del();
      await db.destroy();
    }
  });
});
