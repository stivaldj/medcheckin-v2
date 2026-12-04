import { sendCheckinNow } from '@medcheckin/core';
import { doctorRoute, json } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** D42: a médica pede o check-in agora; o scheduler envia no próximo ciclo. */
export const POST = doctorRoute<{ id: string }>(async ({ db, session, params }) =>
  json(await sendCheckinNow(db, session, params.id, new Date()), 202),
);
