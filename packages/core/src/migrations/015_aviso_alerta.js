/**
 * Aviso de alerta à médica fora da tela (spec 2026-12-04).
 *
 * `alerts.notified_at`: quando o alerta entrou num e-mail para a médica. O backfill marca todos
 * os existentes como já avisados — senão o primeiro ciclo depois do deploy despejaria o
 * histórico na caixa dela.
 *
 * `alert_notice_settings`: uma linha por clínica; sem linha valem os defaults do core.
 */
export async function up(knex) {
  await knex.schema.alterTable('alerts', (t) => {
    t.timestamp('notified_at', { useTz: true });
  });
  await knex('alerts').update({ notified_at: knex.fn.now() });
  await knex.schema.createTable('alert_notice_settings', (t) => {
    t.uuid('clinic_id').primary().references('id').inTable('clinics').onDelete('CASCADE');
    t.boolean('email_enabled').notNullable().defaultTo(true);
    t.specificType('severities', 'text[]').notNullable();
    t.string('window_start', 5).notNullable();
    t.string('window_end', 5).notNullable();
    t.uuid('updated_by').references('id').inTable('users').onDelete('SET NULL');
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex) {
  await knex.schema.dropTable('alert_notice_settings');
  await knex.schema.alterTable('alerts', (t) => {
    t.dropColumn('notified_at');
  });
}
