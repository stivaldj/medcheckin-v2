import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { freshDb, fakeNotifier } from './helpers/db.js';
import { fakeMailer } from '../src/auth/mailer.js';
import {
  getSystemState,
  setSystemState,
  runCycle,
  resetCycleState,
} from '../src/scheduler/cycle.js';
import { checkBackupFreshness, BACKUP_KEYS } from '../src/backup/watch.js';

const H = 3600_000;
const T0 = new Date('2026-12-04T12:00:00Z');
const at = (hours) => new Date(T0.getTime() + hours * H);

describe('alerta de backup atrasado (36 h sem backup bem-sucedido)', () => {
  let db;
  beforeEach(async () => {
    if (db) await db.destroy();
    db = await freshDb();
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('backup recente: não alerta', async () => {
    const mailer = fakeMailer();
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-10).toISOString());
    const r = await checkBackupFreshness(db, T0, { mailer, to: 'ops@example.test' });
    expect(r).toMatchObject({ status: 'ok', alerted: false });
    expect(mailer.sent).toHaveLength(0);
  });

  it('último backup há mais de 36 h: manda e-mail uma vez e repete só depois de 24 h', async () => {
    const mailer = fakeMailer();
    const opts = { mailer, to: 'ops@example.test' };
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-37).toISOString());

    const r1 = await checkBackupFreshness(db, T0, opts);
    expect(r1).toMatchObject({ status: 'stale', alerted: true });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('ops@example.test');
    expect(mailer.sent[0].subject).toMatch(/backup/i);
    expect(mailer.sent[0].text).toContain(at(-37).toISOString());

    const r2 = await checkBackupFreshness(db, at(1), opts);
    expect(r2).toMatchObject({ status: 'stale', alerted: false });
    expect(mailer.sent).toHaveLength(1);

    await checkBackupFreshness(db, at(24), opts);
    expect(mailer.sent).toHaveLength(2);
  });

  it('sem nenhum backup registrado: conta a partir da primeira vigia, não alerta na largada', async () => {
    const mailer = fakeMailer();
    const opts = { mailer, to: 'ops@example.test' };
    const r1 = await checkBackupFreshness(db, T0, opts);
    expect(r1).toMatchObject({ status: 'starting', alerted: false });
    expect((await getSystemState(db))[BACKUP_KEYS.watchSince]).toBe(T0.toISOString());

    await checkBackupFreshness(db, at(35), opts);
    expect(mailer.sent).toHaveLength(0);
    const r3 = await checkBackupFreshness(db, at(37), opts);
    expect(r3).toMatchObject({ status: 'stale', alerted: true });
    expect(mailer.sent[0].text).toMatch(/nenhum backup/i);
  });

  it('limite configurável e falha de SMTP não derruba o ciclo', async () => {
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-5).toISOString());
    const broken = {
      async sendMail() {
        throw new Error('smtp fora');
      },
    };
    const r = await checkBackupFreshness(db, T0, {
      mailer: broken,
      to: 'ops@example.test',
      alertHours: 4,
    });
    expect(r).toMatchObject({ status: 'stale', alerted: false, error: 'smtp fora' });
    // sem carimbo de envio: tenta de novo no próximo ciclo
    expect((await getSystemState(db))[BACKUP_KEYS.alertSentAt]).toBeUndefined();
  });

  it('scheduler recém-subido (PC voltou de dias desligado): espera 2 h pelo catch-up', async () => {
    const mailer = fakeMailer();
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-72).toISOString());
    const opts = { mailer, to: 'ops@example.test', startedAt: at(-0.1) };
    const r = await checkBackupFreshness(db, T0, opts);
    expect(r).toMatchObject({ status: 'stale', alerted: false, reason: 'grace' });
    expect(mailer.sent).toHaveLength(0);
    await checkBackupFreshness(db, at(2), opts);
    expect(mailer.sent).toHaveLength(1);
  });

  it('erro na vigia não derruba o ciclo do scheduler', async () => {
    resetCycleState();
    const broken = { mailer: fakeMailer(), to: 'ops@example.test', alertHours: 'x' };
    await db.raw('drop table system_state cascade');
    await expect(checkBackupFreshness(db, T0, broken)).rejects.toThrow();
    await db.raw(
      'create table system_state (key varchar primary key, value jsonb, updated_at timestamptz default now())',
    );
    const boom = {
      get mailer() {
        throw new Error('vigia quebrada');
      },
    };
    const s = await runCycle(db, T0, { notifier: fakeNotifier(), force: true, backupWatch: boom });
    expect(s.backup).toMatchObject({ status: 'error' });
  });

  it('sem destinatário configurado: só registra o atraso', async () => {
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-40).toISOString());
    const r = await checkBackupFreshness(db, T0, {});
    expect(r).toMatchObject({ status: 'stale', alerted: false, reason: 'no_recipient' });
  });

  it('voltar a ter backup limpa o carimbo do alerta (o próximo atraso alerta na hora)', async () => {
    const mailer = fakeMailer();
    const opts = { mailer, to: 'ops@example.test' };
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-40).toISOString());
    await checkBackupFreshness(db, T0, opts);
    await setSystemState(db, BACKUP_KEYS.lastOk, at(1).toISOString());
    expect(await checkBackupFreshness(db, at(2), opts)).toMatchObject({ status: 'ok' });
    expect(await checkBackupFreshness(db, at(40), opts)).toMatchObject({ alerted: true });
    expect(mailer.sent).toHaveLength(2);
  });

  it('o ciclo do scheduler roda a vigia junto com os alertas (1×/h) quando configurada', async () => {
    resetCycleState();
    const mailer = fakeMailer();
    await setSystemState(db, BACKUP_KEYS.lastOk, at(-50).toISOString());
    const semVigia = await runCycle(db, T0, { notifier: fakeNotifier(), force: true });
    expect(semVigia.backup).toBeNull();
    const s = await runCycle(db, at(0.1), {
      notifier: fakeNotifier(),
      force: true,
      backupWatch: { mailer, to: 'ops@example.test' },
    });
    expect(s.backup).toMatchObject({ status: 'stale', alerted: true });
    expect(mailer.sent).toHaveLength(1);
  });
});
