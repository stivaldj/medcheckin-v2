import { DateTime } from 'luxon';
import { toDT } from '../time.js';
import { AuthError, newToken } from '../auth/tokens.js';
import { logAccess } from '../auth/access.js';
import { ValidationError } from '../errors.js';
import { catalogNameKey } from '../catalog/nameKey.js';
import { findOrCreateCondition } from '../conditions/index.js';
import { storeAttachment } from '../attachments/index.js';
import { noteDay } from '../notes/index.js';
import { logger } from '../logger.js';

const SOURCE = 'versatilis';

function requireDoctor(session) {
  if (!session || session.kind !== 'user')
    throw new AuthError('unauthenticated', 'Sessão da clínica necessária.');
}

function parseDay(raw, formato) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const fmt = (formato || 'DD/MM/AAAA')
    .replace('AAAA', 'yyyy')
    .replace('DD', 'dd')
    .replace('MM', 'MM');
  const d = DateTime.fromFormat(s, fmt);
  if (d.isValid) return d.toISODate();
  const iso = DateTime.fromISO(s);
  return iso.isValid ? iso.toISODate() : null;
}

function splitList(raw, sep) {
  return String(raw ?? '')
    .split(sep || ';')
    .map((s) => s.trim())
    .filter(Boolean);
}

// `existing.birth_date` chega do Postgres como Date (coluna `date`, sem type parser custom em
// db.js). `noteDay` (mesmo conversor canônico usado em notas: luxon fromJSDate().toISODate() no
// fuso do processo — o mesmo fuso que o driver pg usou para montar o Date) evita o deslocamento
// de dia que `toISOString()` (sempre UTC) causaria em hosts de fuso positivo.
function dateStr(v) {
  if (v == null) return null;
  return noteDay(v);
}

function fileFor(mapa, item) {
  const padrao = mapa?.pdf?.padrao || '{ref}.pdf';
  return padrao.replace('{ref}', item.ref).replace('{nome}', item.name);
}

/**
 * D39 — plano puro (sem I/O): classifica cada linha do CSV.
 * `existing`: pacientes da clínica `{ id, name_key, birth_date, external_ref }`.
 * Casa por external_ref; senão por name_key + birth_date (ambos presentes e iguais).
 * Mesmo name_key com nascimento diferente ou ausente em um dos lados → colisão. Duas linhas do
 * CSV com o mesmo name_key, ou o mesmo `ref`, também colidem entre si. `exact.length > 1`
 * (dois cadastros já exatamente iguais em nome+nascimento) também colide: não há como escolher
 * um sem intervenção humana.
 * `plan.ignoradas`: linhas sem `ref` ou com nome curto demais para virar paciente — não entram em
 * nenhuma das outras listas, mas ficam registradas (índice 1-based da linha de dados do CSV, sem
 * contar o cabeçalho) para a médica saber que a linha foi vista e por quê não virou nada.
 */
export function planImport({ rows, mapa, pdfFiles = [], existing = [] }) {
  const col = mapa?.colunas ?? {};
  if (!col.ref || !col.nome)
    throw new ValidationError('mapa.colunas precisa de ref e nome.', 'mapa');
  const byRef = new Map(
    existing.filter((e) => e.external_ref).map((e) => [String(e.external_ref), e]),
  );
  const byKey = new Map();
  for (const e of existing) {
    if (!byKey.has(e.name_key)) byKey.set(e.name_key, []);
    byKey.get(e.name_key).push(e);
  }
  const items = [];
  const ignoradas = [];
  rows.forEach((r, idx) => {
    const linha = idx + 1;
    const ref = String(r[col.ref] ?? '').trim();
    const name = String(r[col.nome] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!ref) {
      ignoradas.push({ linha, motivo: 'sem id' });
      return;
    }
    if (name.length < 2) {
      ignoradas.push({ linha, motivo: 'nome ausente ou muito curto' });
      return;
    }
    items.push({
      ref,
      name,
      name_key: catalogNameKey(name),
      birth_date: col.nascimento ? parseDay(r[col.nascimento], mapa.formatoData) : null,
      phone: col.telefone ? String(r[col.telefone] ?? '').trim() || null : null,
      conditions: col.condicoes ? splitList(r[col.condicoes], mapa.separadorCondicoes) : [],
      consultas: col.consultas
        ? splitList(r[col.consultas], mapa.separadorConsultas || '|')
            .map((d) => parseDay(d, mapa.formatoData))
            .filter(Boolean)
        : [],
      pdf: null,
    });
  });
  const pdfSet = new Set(pdfFiles);
  const csvKeys = new Map();
  for (const i of items) csvKeys.set(i.name_key, (csvKeys.get(i.name_key) ?? 0) + 1);
  const csvRefs = new Map();
  for (const i of items) csvRefs.set(i.ref, (csvRefs.get(i.ref) ?? 0) + 1);

  const plan = {
    criar: [],
    casar: [],
    colidir: [],
    pdfSemPaciente: [],
    pacienteSemPdf: [],
    ignoradas,
  };
  const usedPdf = new Set();
  const colide = (item, motivo) =>
    plan.colidir.push({ ref: item.ref, name: item.name, birth_date: item.birth_date, motivo });
  for (const item of items) {
    const f = fileFor(mapa, item);
    if (pdfSet.has(f)) {
      item.pdf = f;
      usedPdf.add(f);
    } else plan.pacienteSemPdf.push(item.ref);

    if ((csvRefs.get(item.ref) ?? 0) > 1) {
      colide(item, 'id repetido no CSV');
      continue;
    }
    const byRefHit = byRef.get(item.ref);
    if (byRefHit) {
      plan.casar.push({ ...item, existingId: byRefHit.id });
      continue;
    }
    if ((csvKeys.get(item.name_key) ?? 0) > 1) {
      colide(item, 'mesmo nome em mais de uma linha do CSV');
      continue;
    }
    const sameKey = byKey.get(item.name_key) ?? [];
    const exact = sameKey.filter(
      (e) => e.birth_date && item.birth_date && dateStr(e.birth_date) === item.birth_date,
    );
    if (exact.length === 1) {
      plan.casar.push({ ...item, existingId: exact[0].id });
    } else if (exact.length > 1) {
      colide(item, 'mais de um paciente já cadastrado com este nome e nascimento');
    } else if (sameKey.length > 0) {
      colide(
        item,
        `homônimo já cadastrado com nascimento ${sameKey.map((e) => dateStr(e.birth_date) ?? 'desconhecido').join(', ')}`,
      );
    } else {
      plan.criar.push(item);
    }
  }
  plan.pdfSemPaciente = pdfFiles.filter((f) => !usedPdf.has(f));
  return plan;
}

/**
 * Executa o plano por paciente, em transação para o paciente + notas; condições via
 * find-or-create (autocommit, D34) e anexo via storeAttachment (idempotente por sha256) fora dela.
 * `readPdf(nomeArquivo) → Buffer | null`. Reexecutar não duplica: unique parcial em external_ref,
 * onConflict nos vínculos, sha256 nos anexos, e notas importadas checadas por (patient, source.ref).
 * D39: recusa gravar se `plan.colidir` não está vazio — defesa em profundidade além da UI, que já
 * deveria ter bloqueado o botão de executar com colisões pendentes.
 */
/** Erro do dado da linha (corrigível no CSV), não da infraestrutura. Postgres 22xxx/23xxx. */
function isDataError(err) {
  if (err instanceof ValidationError || err instanceof AuthError) return true;
  if (err?.importLinha) return true;
  return typeof err?.code === 'string' && /^2[23][0-9A-Z]{3}$/.test(err.code);
}

export async function executeImport(db, session, plan, { readPdf }, now) {
  requireDoctor(session);
  if (plan.colidir.length)
    throw new ValidationError(
      `Há ${plan.colidir.length} colisão(ões) não resolvida(s); ajuste o CSV ou o mapa antes de gravar.`,
      'colidir',
    );
  const nowJs = toDT(now).toJSDate();
  const out = { created: 0, matched: 0, attached: 0, notes: 0, falhas: [] };
  // Erro isolado por linha: uma linha ruim vira item em `falhas` e o lote segue. A transação por
  // paciente desfaz paciente, respondente, vínculos e notas da linha que falhou; só as condições
  // criadas antes dela ficam no catálogo (entrada de catálogo, reaproveitada no rerun). Rodar de
  // novo (idempotente) retoma só o que faltou.
  // Erro de infraestrutura (banco fora, disco cheio) não é da linha: aborta o lote em vez de
  // transformar cada linha restante numa "falha" igual. O parcial vai junto no erro.
  const falhou = (item, etapa, err) => {
    if (!isDataError(err)) {
      err.importParcial = out;
      throw err;
    }
    const motivo = String(err?.message || err).slice(0, 200);
    out.falhas.push({ ref: item.ref, name: item.name, etapa, motivo });
    logger.warn('import.item_failed', { ref: item.ref, etapa, code: err?.code ?? null });
  };

  for (const item of [...plan.casar, ...plan.criar]) {
    let patientId;
    const counts = { created: 0, matched: 0, notes: 0 };
    const conditionIds = [];
    try {
      for (const name of item.conditions) {
        const { condition } = await findOrCreateCondition(db, session, { name });
        if (!conditionIds.includes(condition.id)) conditionIds.push(condition.id);
      }
    } catch (err) {
      falhou(item, 'condicao', err);
      continue;
    }
    try {
      patientId = await db.transaction(async (trx) => {
        let id = item.existingId ?? null;
        if (id) {
          // Escopo de clínica no where: `existingId` vem do plano (calculado a partir de
          // `existing`, já filtrado por clínica), mas o update tem que reafirmar isso — nunca
          // confiar só no id vindo de fora da transação de escrita.
          const updated = await trx('patients')
            .where({ id, clinic_id: session.clinicId })
            .update({
              external_source: SOURCE,
              external_ref: item.ref,
              imported_at: trx.raw('coalesce(imported_at, ?)', [nowJs]),
              birth_date: trx.raw('coalesce(birth_date, ?)', [item.birth_date]),
              updated_at: trx.fn.now(),
            })
            .returning('id');
          if (!updated.length)
            throw new AuthError('not_found', 'Paciente não encontrado na clínica.');
          counts.matched += 1;
        } else {
          const [p] = await trx('patients')
            .insert({
              clinic_id: session.clinicId,
              name: item.name,
              name_key: item.name_key,
              birth_date: item.birth_date,
              timezone: 'America/Cuiaba',
              status: 'registered',
              external_source: SOURCE,
              external_ref: item.ref,
              imported_at: nowJs,
              created_by: session.userId,
            })
            .returning('id');
          id = p.id;
          counts.created += 1;
          // Registrada, não some — se veio telefone, cadastra o respondente "paciente" para que
          // ela já possa responder quando a médica ativar o acompanhamento (status continua
          // `registered`; nada é enviado até lá).
          if (item.phone) {
            await trx('respondents').insert({
              patient_id: id,
              kind: 'patient',
              name: item.name,
              phone: item.phone,
              can_answer: true,
              receives_alarms: true,
              invite_token: newToken(),
            });
          }
        }
        if (conditionIds.length)
          await trx('patient_conditions')
            .insert(conditionIds.map((condition_id) => ({ patient_id: id, condition_id })))
            .onConflict(['patient_id', 'condition_id'])
            .ignore();
        for (const day of item.consultas) {
          const ref = `${item.ref}:${day}`;
          const exists = await trx('clinical_notes')
            .where({ patient_id: id, kind: 'importada' })
            .whereRaw("source->>'system' = ? and source->>'ref' = ?", [SOURCE, ref])
            .first();
          if (exists) continue;
          await trx('clinical_notes').insert({
            patient_id: id,
            kind: 'importada',
            occurred_at: day,
            body: 'Consulta registrada no Versatilis',
            source: JSON.stringify({ system: SOURCE, ref }),
            created_by: session.userId,
          });
          counts.notes += 1;
        }
        await logAccess(
          trx,
          {
            session,
            patientId: id,
            route: 'patients.import',
            action: item.existingId ? 'update' : 'create',
          },
          now,
        );
        return id;
      });
    } catch (err) {
      falhou(item, 'paciente', err);
      continue;
    }
    // só conta depois do commit: transação desfeita não infla o relatório
    out.created += counts.created;
    out.matched += counts.matched;
    out.notes += counts.notes;
    if (item.pdf) {
      try {
        const buf = await readPdf(item.pdf);
        if (buf) {
          const before = await db('attachments').where({ patient_id: patientId }).count().first();
          await storeAttachment(
            db,
            session,
            patientId,
            { buffer: buf, originalName: item.pdf, mime: 'application/pdf', source: 'import' },
            now,
          );
          const after = await db('attachments').where({ patient_id: patientId }).count().first();
          if (Number(after.count) > Number(before.count)) out.attached += 1;
        } else {
          falhou(
            item,
            'anexo',
            Object.assign(new Error(`não consegui ler ${item.pdf}`), { importLinha: true }),
          );
        }
      } catch (err) {
        falhou(item, 'anexo', err);
      }
    }
  }
  return out;
}
