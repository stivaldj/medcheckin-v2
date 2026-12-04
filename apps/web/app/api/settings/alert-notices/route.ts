import { getAlertNoticeSettings, saveAlertNoticeSettings, logAccess } from '@medcheckin/core';
import { doctorRoute, json } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Aviso de alerta à médica fora da tela: quais gravidades e em que horário (spec 2026-12-04). */
export const GET = doctorRoute(async ({ db, session }) =>
  json(await getAlertNoticeSettings(db, session.clinicId)),
);

export const PUT = doctorRoute(async ({ db, session, body }) => {
  const saved = await saveAlertNoticeSettings(db, session, body as Record<string, unknown>);
  await logAccess(
    db,
    { session, route: '/api/settings/alert-notices', action: 'alert_notices.update' },
    new Date(),
  );
  return json(saved);
});
