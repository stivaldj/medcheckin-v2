import { NextResponse } from 'next/server';
import { optOutRespondent, ValidationError } from '@medcheckin/core';
import { respondentRoute } from '@/lib/api';
import { sessionCookie } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** D41: o respondente sai do acompanhamento. Exige `{ confirmar: true }` — clique acidental não sai. */
export const POST = respondentRoute(async ({ db, session, body }) => {
  if ((body as { confirmar?: unknown })?.confirmar !== true)
    throw new ValidationError('Confirme que quer sair do acompanhamento.', 'confirmar');
  const r = await optOutRespondent(db, session, new Date());
  const res = NextResponse.json({ ok: true, patient_paused: r.patientPaused });
  res.headers.set('set-cookie', sessionCookie('respondent', null));
  return res;
});
