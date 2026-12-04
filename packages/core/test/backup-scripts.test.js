import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, readdir, rm, chmod, utimes, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const run = promisify(execFile);
const HERE =
  typeof import.meta.dirname === 'string'
    ? import.meta.dirname
    : path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const BACKUP = path.join(ROOT, 'scripts/backup.sh');
const GUARD = path.join(ROOT, 'scripts/backup-guard.sh');

/** pg_dump e psql de mentira: o teste é do script, não do Postgres. */
async function stubBin(dir) {
  const bin = path.join(dir, 'bin');
  await mkdir(bin);
  await writeFile(
    path.join(bin, 'pg_dump'),
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-f" ] && { shift; printf "PGDMP-fake" > "$1"; }; shift; done\n',
  );
  await writeFile(
    path.join(bin, 'psql'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${path.join(dir, 'psql.log')}"\n`,
  );
  await chmod(path.join(bin, 'pg_dump'), 0o755);
  await chmod(path.join(bin, 'psql'), 0o755);
  return bin;
}

describe('scripts/backup.sh', () => {
  let dir, out;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mc-bkp-'));
    out = path.join(dir, 'out');
    await mkdir(out);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('.sha256 no formato do sha256sum (-c confere) e registra o sucesso no system_state', async () => {
    const bin = await stubBin(dir);
    const { stdout } = await run('sh', [BACKUP], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: out,
        BACKUP_PASSPHRASE: 'teste-nao-e-segredo',
      },
    });
    expect(stdout).toContain('"msg":"backup.ok"');
    const files = await readdir(out);
    const dump = files.find((f) => /^medcheckin-.*\.dump\.enc$/.test(f));
    expect(dump).toBeTruthy();
    const sum = await readFile(path.join(out, `${dump}.sha256`), 'utf8');
    expect(sum).toMatch(new RegExp(`^[0-9a-f]{64}  ${dump.replace(/\./g, '\\.')}\\n$`));
    await run('sha256sum', ['-c', `${dump}.sha256`], { cwd: out }); // lança se não conferir
    const psql = await readFile(path.join(dir, 'psql.log'), 'utf8');
    expect(psql).toContain('backup.last_ok_at');
    // marcador de sucesso para o catch-up; nada em claro nem pela metade na pasta
    expect(files).toContain('.last_ok');
    expect(files.filter((f) => /\.tmp-|\.part$/.test(f))).toEqual([]);
  });

  it('falha no meio (openssl quebrado): não deixa dump em claro, .enc pela metade nem marcador', async () => {
    const bin = await stubBin(dir);
    await writeFile(path.join(bin, 'openssl'), '#!/bin/sh\necho quebrado >&2\nexit 1\n');
    await chmod(path.join(bin, 'openssl'), 0o755);
    const err = await run('sh', [BACKUP], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: out,
        BACKUP_PASSPHRASE: 'teste-nao-e-segredo',
        TMPDIR: dir,
      },
    }).catch((e) => e);
    expect(err.code).not.toBe(0);
    expect(err.stdout).toContain('backup.failed');
    expect(await readdir(out)).toEqual([]);
    expect((await readdir(dir)).filter((f) => /dump|tar/.test(f))).toEqual([]);
  });

  it('psql falhando: backup fica, mas o log diz por quê', async () => {
    const bin = await stubBin(dir);
    await writeFile(path.join(bin, 'psql'), '#!/bin/sh\necho "FATAL: senha errada" >&2\nexit 2\n');
    const { stdout } = await run('sh', [BACKUP], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: out,
        BACKUP_PASSPHRASE: 'teste-nao-e-segredo',
      },
    });
    expect(stdout).toContain('"msg":"backup.record_failed"');
    expect(stdout).toContain('senha errada');
  });
});

describe('scripts/backup-guard.sh (catch-up)', () => {
  let dir, marker, cmd;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mc-guard-'));
    marker = path.join(dir, 'ran');
    cmd = path.join(dir, 'fake-backup.sh');
    await writeFile(cmd, `#!/bin/sh\necho ran >> "${marker}"\n`);
    await chmod(cmd, 0o755);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const guard = (args = []) =>
    run('sh', [GUARD, ...args], {
      env: { PATH: process.env.PATH, BACKUP_DIR: dir, BACKUP_CMD: cmd },
    });
  const ran = async () =>
    (await readFile(marker, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;

  it('pasta sem backup: roda agora', async () => {
    const { stdout } = await guard();
    expect(stdout).toContain('backup.catchup_run');
    expect(await ran()).toBe(1);
  });

  it('backup bem-sucedido há menos de 20 h: não roda', async () => {
    await writeFile(path.join(dir, '.last_ok'), '2026-12-04T03:15:01Z');
    const { stdout } = await guard();
    expect(stdout).toContain('backup.catchup_skip');
    expect(await ran()).toBe(0);
  });

  it('arquivo recente sem marcador de sucesso (backup que falhou no meio): roda', async () => {
    await writeFile(path.join(dir, 'medcheckin-20261204T031500Z.dump.enc'), 'x');
    await guard();
    expect(await ran()).toBe(1);
  });

  it('backup bem-sucedido há mais de 20 h: roda agora', async () => {
    const f = path.join(dir, '.last_ok');
    await writeFile(f, 'x');
    const old = new Date(Date.now() - 21 * 3600_000);
    await utimes(f, old, old);
    await guard();
    expect(await ran()).toBe(1);
  });

  it('--force roda mesmo com backup recente (a rodada diária das 03:15)', async () => {
    await writeFile(path.join(dir, '.last_ok'), 'x');
    await guard(['--force']);
    expect(await ran()).toBe(1);
  });
});
