/**
 * D41 — o respondente sai do acompanhamento pelo próprio app (revoga o consentimento, LGPD art. 18
 * IX). `consent_revoked_at` guarda quando; `accepted_at` volta a null (o scheduler só fala com
 * quem aceitou), então voltar exige convite novo e novo aceite do termo.
 */
export async function up(knex) {
  await knex.schema.alterTable('respondents', (t) => {
    t.timestamp('consent_revoked_at', { useTz: true });
  });
}

export async function down(knex) {
  await knex.schema.alterTable('respondents', (t) => {
    t.dropColumn('consent_revoked_at');
  });
}
