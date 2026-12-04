# Inventário do v1 cruzado com o v2

Gerado em 2026-09-14 a partir de `../cbd-clinical-upgrade-v1` (main @ 10ea49e, `docs/legacy`, `docs/`, `tasks/PLANO_MEDCHECKIN`, código) e do clone `../medcheck-G01` (branch `gate/G21-scoring-vivo`, 17 commits à frente da main do v1). Propósito: enxergar tudo que foi pensado, planejado, feito ou descartado no v1 para programar o roadmap do v2.

Legenda v1: **feita** · **parcial** · **aberta** (gate/fix nunca fechado) · **ideia** (só brainstorm) · **descartada**.
Legenda v2: **feita** (etapa E0–E9.3) · **parcial** · **planejada** (PLANO/spec) · **fora** (decisão registrada de não fazer) · **não existe** (ninguém decidiu).

## Placar

|                       | v1                                                               | v2                                                                    |
| --------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| Gates/etapas fechados | 6 de 23 gates (G00, G01, G02, G10, G13, G20) + G21 aguardando ok | E0–E9.3 + correções da auditoria 25/08 + design pass + deploy em casa |
| Abertos               | 16 gates, 12 dependem de decisão de negócio                      | E9 (semana), E10 (rodada), E11, E12, D34 medicação por nome           |
| Testes                | 97 → 121 (G01)                                                   | Vitest contra PG real + Playwright                                    |
| Código                | ~36k linhas, `index.js` com 7.732 linhas e ~190 rotas            | monorepo TS/JS, 25 tabelas, 11 migrations, ~39 rotas de API           |

## Horizontes sugeridos

**Agora (antes do piloto)**

1. Medicação por nome (D34) — spec pronta, código não. Sem isso a médica não cadastra medicação numa clínica nova.
2. Prova em iPhone e Android reais — o v1 nunca fez (F20 ficou no emulador); roteiro em `docs/SHADOW_RUN.md`.
3. Termo de consentimento v2 + ícone real da clínica + decisão sobre redigir nomes na conduta.
4. Deploy remoto ou de casa estável 7 dias, SMTP de produção, uptime provado.
5. Shadow run 7 dias → piloto 30 dias com critérios já congelados.
6. Higiene do v1 que continua pendente do dono: rotacionar chaves Memed/OpenClaw que estavam em `.env`; cópia cifrada do `cbd.sqlite` (910 prontuários reais) fora do laptop.

**Depois do piloto (candidatos vindos do v1, em ordem sugerida)**

1. Avisar a médica de alerta crítico fora da tela (push ou e-mail). O v1 mandava pelo WhatsApp da médica; o v2 só mostra em `/hoje`.
2. Botão "enviar check-in agora" por paciente (v1 tinha; útil para testar aparelho no consultório).
3. E12 prontuário mínimo: notas clínicas + CID-10 local (o v1 já tem `cid10.json` embarcado) + importação de histórico (anexos/exames, tabelas que o v1 criou e nunca usou).
4. Escalas validadas (PHQ-9, GAD-7, EQ-5D) sobre as perguntas extras — candidato nº1 do G70 do v1.
5. Glossário de indicadores na linguagem da médica (`docs/INDICADORES.md`) — o G12 do v1 nunca fechou porque "sem resposta" tinha 4 definições.
6. Revogação de consentimento pelo próprio paciente no app (opt-out) — G22 do v1 nunca fez; hoje só a médica anonimiza.
7. Preview/simulador do questionário "como o paciente vê" (v1 tinha simulador de branching).
8. Rotina de alarmes imprimível (v1 tinha PDF da rotina) e relatório em PDF server-side.
9. Tags de condição/diagnóstico por paciente.
10. E11 WhatsApp "responda no app" — só se push no iOS falhar no piloto.
11. Papel de secretária (RBAC) e multi-médico (D1) — só com segundo médico real.
12. Prescrição eletrônica: a RFC D4 (Memed vs e-Receita CFM vs PDF) nunca foi escrita; decidir antes de codar.
13. IA clínica "pergunte ao prontuário" — reabrir só com as lições do v1: bundle com `source_refs`, citações obrigatórias, consent gate, pseudonimização antes de sair da máquina, nunca sugerir dose.

**Icebox (fora por decisão, não reabrir sem pedido da médica)**
Consultas, agenda, sala de vídeo (Jitsi), transcrição (Whisper/Vosk/Meet), financeiro/procedimentos/pacotes/importadores de faturamento, `/history`, `/report` semanal, post-its, questionários por horário, coortes, BullMQ/Redis, `/metrics` Prometheus, OTEL.

## Pacientes e prontuário

| Ideia                                                             | v1                                      | v2                                | Próximo passo                           |
| ----------------------------------------------------------------- | --------------------------------------- | --------------------------------- | --------------------------------------- |
| CRUD de pacientes                                                 | feita                                   | feita (E4)                        | —                                       |
| Lista paginada com busca e filtros (alertas, piora, sem resposta) | feita (F8)                              | feita (`listPatients` com resumo) | conferir filtros equivalentes no piloto |
| Ficha em tabs, header enxuto                                      | feita (F14/F15)                         | feita (design pass)               | —                                       |
| Grade 14 dias × perguntas                                         | aberta (G43, "principal buraco")        | feita (`patientGrid`, heatmap)    | —                                       |
| Cuidador como respondente de 1ª classe                            | ideia (prompt v2)                       | feita (`respondents`)             | —                                       |
| Consentimento por paciente                                        | parcial (`consent_at`, enforcement off) | feita (aceite por token)          | termo v2 + reaceite                     |
| Pausar / alta                                                     | parcial (`detectPause` por texto)       | feita (`updatePatient`, D28)      | —                                       |
| Notas clínicas                                                    | feita                                   | não existe                        | E12                                     |
| Prontuário com templates                                          | parcial (tabelas com 0 linhas)          | fora                              | E12                                     |
| CID-10 local / CID-11 OMS                                         | feita / stub sempre vazio               | fora                              | E12 (reaproveitar `cid10.json`)         |
| Anexos + extração de exames + gráfico                             | parcial (tabelas vazias)                | fora                              | E12 importação agêntica                 |
| Timeline clínica                                                  | parcial (JSON cru na tela)              | feita (grade + histórico)         | —                                       |
| Tags de condição                                                  | feita (com 8 nomes de paciente vazados) | não existe                        | candidato pós-piloto                    |
| Endereço/CEP (ViaCEP), responsável financeiro                     | feita                                   | fora                              | —                                       |
| Avatar do paciente                                                | feita (commitado no git, sem volume)    | fora                              | —                                       |
| Post-its                                                          | feita → FILLER                          | fora                              | —                                       |
| Export CSV por paciente                                           | feita (sem proteção formula injection)  | fora (há `export.zip` LGPD)       | —                                       |

## Medicação e dose

| Ideia                                          | v1                                     | v2                                                              | Próximo passo                   |
| ---------------------------------------------- | -------------------------------------- | --------------------------------------------------------------- | ------------------------------- |
| Dose como entidade (histórico de ajustes)      | ideia                                  | feita (`dose_events`, `adjustDose`)                             | —                               |
| Episódios titulação/manutenção                 | ideia                                  | feita                                                           | —                               |
| Gráfico sintoma × dose (antes/depois)          | base (`beforeAfter.js`)                | feita (E6)                                                      | —                               |
| Medicações com horários semânticos + HH:MM     | feita                                  | feita como rotina por período (E9.1)                            | —                               |
| Lembrete de medicação com confirmação          | parcial (marcado `confirmed` no envio) | fora por decisão (D15–D18: lembrete puro, adesão pela pergunta) | —                               |
| PDF da rotina + envio por WhatsApp             | feita                                  | não existe                                                      | candidato: rotina imprimível    |
| Busca de medicamento em base externa (OpenFDA) | feita                                  | fora (D34 §3)                                                   | —                               |
| Medicação por nome, produto nasce junto        | —                                      | planejada (D34, spec pronta)                                    | **agora**                       |
| Prescrição Memed                               | parcial (HML, chaves comprometidas)    | fora                                                            | RFC D4 antes de qualquer código |
| Adesão 30 dias                                 | feita (4 fórmulas diferentes)          | feita (uma fonte, pergunta sim/não)                             | —                               |

## Check-in e canal

| Ideia                                              | v1                           | v2                                          | Próximo passo             |
| -------------------------------------------------- | ---------------------------- | ------------------------------------------- | ------------------------- |
| Máquina de estados do check-in                     | feita                        | feita (portada, `recordAnswer` estruturado) | —                         |
| Check-in só avança com envio real                  | feita (G10)                  | feita (L2)                                  | —                         |
| Perguntas em banco, 4 tipos, editor sem JSON       | feita (F11)                  | feita (E4)                                  | —                         |
| Branching condicional                              | feita                        | feita (condicionais)                        | —                         |
| Simulador / preview do fluxo                       | feita                        | não existe                                  | candidato                 |
| Reordenar por drag & drop                          | feita                        | ?                                           | verificar                 |
| Perguntas extras por paciente                      | parcial (`overrides`)        | feita (E9.2)                                | —                         |
| Horário por paciente com presets                   | feita (plano + override)     | feita (E9.2)                                | —                         |
| Múltiplos check-ins/dia, questionários por horário | feita (mig 015/028)          | fora                                        | —                         |
| Quiet hours                                        | feita só no outbound         | feita (next-run + recusa de horário)        | —                         |
| Dedup de envio                                     | feita (`dedup_key`)          | feita (`notifications.dedup_key`, claim)    | —                         |
| Retry/backoff com erro visível                     | feita                        | feita (`attempts`, falha contada)           | —                         |
| Expirar check-ins antigos                          | aberta (G12/G21)             | feita (`expireCheckins` 24 h)               | —                         |
| Enviar check-in agora (botão)                      | feita                        | não existe                                  | candidato pós-piloto      |
| Mensagem de teste                                  | feita (`/profile/send-test`) | feita (push-test no onboarding)             | —                         |
| Templates de mensagem por médico                   | feita                        | não existe                                  | baixo                     |
| Parser tolerante ("sete", "7/10")                  | aberta (G22)                 | fora (resposta estruturada)                 | —                         |
| Opt-out / pausa por palavra ("SAIR", "PAUSAR 7")   | aberta (G22)                 | não existe (só médica pausa)                | candidato: opt-out no app |
| Limite de tentativas + `needs_human`               | aberta (G22)                 | coberto por missed + `no_response`          | —                         |
| Canal PWA + Web Push                               | ideia                        | feita (E5)                                  | prova em aparelho real    |
| WhatsApp (OpenClaw gateway/CLI)                    | feita → descartada           | fora                                        | —                         |
| WhatsApp via Evolution API                         | planejada (G40/G41)          | E11 opcional                                | só se push iOS falhar     |
| WhatsApp Cloud API oficial                         | descartada (D1)              | —                                           | —                         |
| Throttle anti-ban, allowlist, chip dedicado        | parcial                      | N/A (push)                                  | volta com E11             |
| Onboarding guiado, QR, guia impresso               | —                            | feita (E9.3)                                | —                         |

## Alertas e triagem

| Ideia                                                 | v1                      | v2                                          | Próximo passo                |
| ----------------------------------------------------- | ----------------------- | ------------------------------------------- | ---------------------------- |
| Regras por score (streak, queda rápida, 2 dias baixo) | feita                   | feita                                       | —                            |
| `trend_negative` (trend_7d ≤ −1,5)                    | feita                   | ?                                           | verificar se vale portar     |
| `no_response` só com envio real                       | feita (G10)             | feita                                       | —                            |
| Limiar por pergunta (risco por pergunta)              | feita no G01 (mig 032)  | feita (`threshold:{key}`)                   | —                            |
| Efeito adverso como classe própria                    | ideia                   | feita (`side_effect`)                       | —                            |
| Falha de entrega                                      | feita (`send_failures`) | feita (`delivery_failed`)                   | —                            |
| Ack / resolver / nota                                 | feita                   | feita                                       | —                            |
| Conduta obrigatória ao resolver                       | aberta (G43)            | feita                                       | —                            |
| Nota do alerta visível                                | aberta                  | feita (`/actions`)                          | —                            |
| Silenciar por paciente/regra                          | feita (F10)             | feita                                       | —                            |
| Avisar a médica fora da tela (WhatsApp/push/e-mail)   | feita (JID do perfil)   | não existe                                  | **candidato nº1 pós-piloto** |
| Escalonamento com ack/SLA                             | ideia (G70)             | não existe                                  | icebox                       |
| Alerta operacional (worker parou)                     | aberta                  | feita (heartbeat, uptime-check, health 503) | —                            |
| Dashboard + inbox numa tela "Hoje"                    | planejada (G43)         | feita (E6)                                  | —                            |
| Regras extras por diagnóstico/protocolo               | ideia (V1.1)            | não existe                                  | icebox                       |

## Indicadores e relatórios

| Ideia                                                        | v1                                           | v2                                  | Próximo passo                       |
| ------------------------------------------------------------ | -------------------------------------------- | ----------------------------------- | ----------------------------------- |
| Score diário 0–10 com pesos e direção                        | feita (nunca rodou até G21)                  | feita (null sem dado)               | —                                   |
| Definição única de indicadores                               | aberta (G12, 4 definições de "sem resposta") | parcial (L7: métrica nasce no core) | `docs/INDICADORES.md` para a médica |
| Relatório 30 dias imprimível                                 | feita                                        | feita (E7)                          | —                                   |
| PDF server-side                                              | ideia (V1.1)                                 | não existe                          | baixo                               |
| Relatório de evolução para consulta                          | ideia (G70)                                  | parcial (30 d cobre)                | E12                                 |
| Resumo semanal `/report`, `/history`                         | feita → cortar                               | fora                                | —                                   |
| Escalas validadas PHQ-9/GAD-7/EQ-5D                          | ideia (G70 nº1)                              | não existe                          | candidato pós-piloto                |
| Coortes, tendência estatística                               | ideia                                        | não existe                          | icebox                              |
| Relatório de shadow run e de piloto com critérios congelados | —                                            | feita                               | rodar                               |

## Segurança, LGPD, identidade

| Ideia                                   | v1                                    | v2                                        | Próximo passo              |
| --------------------------------------- | ------------------------------------- | ----------------------------------------- | -------------------------- |
| Login                                   | scrypt + cookie                       | link mágico + convite por token (D14)     | —                          |
| Multi-tenant                            | `user_id` (worker fail-closed em G13) | `clinic_id` em tudo, cross-clinic → 404   | multi-médico é D1 futura   |
| Audit de acesso ao prontuário           | aberta (G51)                          | feita (`access_audit`)                    | —                          |
| Export LGPD / anonimizar / retenção     | aberta (G51)                          | feita (E7)                                | —                          |
| Consentimento versionado + revogação    | parcial                               | parcial (aceite = consentimento)          | termo v2; opt-out no app   |
| CSRF, cookie Secure, CSP, XSS           | aberta (G14)                          | feita (`assertSameOrigin`, Caddy headers) | —                          |
| Redação de PII em log                   | parcial (não redigia `text`)          | feita                                     | —                          |
| Criptografia at-rest                    | aberta                                | backup cifrado; disco não                 | decisão de infra           |
| Backup off-site + restore drill         | aberta (G50)                          | feita (rclone/Syncthing, drill com hash)  | —                          |
| Rotação de chaves Memed/OpenClaw        | pendência do dono (G01)               | —                                         | **fazer**                  |
| `cbd.sqlite` real fora do laptop        | pendência do dono (G01)               | —                                         | **fazer**                  |
| Papel de secretária (RBAC)              | ideia (G70)                           | não existe                                | pós-piloto                 |
| Identidade "MedCheck-in", logo, domínio | feita (D7) / ideia                    | ícone placeholder                         | ícone real antes do piloto |

## Infra e qualidade

| Ideia                                | v1                                   | v2                           | Próximo passo                |
| ------------------------------------ | ------------------------------------ | ---------------------------- | ---------------------------- |
| Postgres de verdade                  | parcial ("ilusório", 0 `.returning`) | feita desde o 1º commit      | —                            |
| CI com PG real                       | aberta (G30)                         | feita                        | —                            |
| Docker/Compose/Caddy/TLS             | parcial (defaults inseguros)         | feita (`:?` em todo segredo) | —                            |
| SIGTERM / unhandledRejection         | aberta                               | feita no scheduler           | —                            |
| Locks (PID em `/tmp`)                | aberta                               | `notification_claim`         | —                            |
| `/metrics` Prometheus + OTEL         | feita                                | não existe                   | icebox                       |
| Baseline anti-regressão de contagens | feita (G00)                          | `audit-check` + pre-push     | —                            |
| Lighthouse 100/100/100 a11y          | feita (F19)                          | contraste WCAG medido        | rodar Lighthouse/perf no PWA |
| Teste em aparelho real               | nunca (F20 emulador)                 | pendente                     | **agora**                    |
| TypeScript                           | RFC D3 nunca escrita                 | web em TS, core em JS        | —                            |
| Protocolo RED→GREEN, PR, CI verde    | feita (gates)                        | feita (etapas)               | —                            |

## IA clínica (tudo fora do v2 hoje)

| Ideia                                                                  | v1                                                | Lição a levar                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Chat "AI Clínico" com bundle de 90 d e SSE                             | parcial (503 sem OpenClaw)                        | bundle com `source_refs`, citações obrigatórias |
| Orquestrador + 6 especialistas + `agent_jobs`                          | parcial, substituía o engine no inbound (bug G20) | IA nunca no caminho crítico do check-in         |
| SOUL.md: nunca inventar, nunca dose, sempre citar, confiança explícita | feita                                             | reusar como contrato de qualquer agente         |
| Pseudonimização do bundle antes de sair                                | planejada (G44)                                   | obrigatório antes de E12 usar LLM externo       |
| Consent gate para IA                                                   | planejada                                         | versionar consentimento de IA à parte           |
| Transcrição Whisper/Vosk/Meet, rascunho de prontuário                  | parcial                                           | só com E12 e revisão humana obrigatória         |
| Ações do agente com aprovação manual                                   | feita (consulta)                                  | padrão para importação agêntica                 |

## Descartados com motivo (não reabrir sem pedido)

- OpenClaw como runtime e como transporte (revogado 2026-08-16; injeção de comando, não existe na imagem Docker).
- WhatsApp como canal principal do paciente (D2: parser, ban, dado de saúde).
- Botões Tomei/Não tomei/Tive efeito no alarme (D15–D18).
- Bloqueio de atendimento por pendência financeira (pedido da médica).
- Post-its e aba Timeline (FILLER).
- Perguntas hardcoded em `questions.js`; hardcode clínico nas mensagens.
- SQLite ou qualquer condição por dialeto (D6).
- Auth.js (D14), SMS pago (D10), e-mail obrigatório para respondente (D12).
- Dose semanal/assimétrica estruturada (texto livre cobre).
- Catálogo externo de medicamentos (nenhum cobre RDC 327/660).
- Hard delete de dado clínico; anonimizar a conduta (CFM 1.821/2007).
- Tour animado, vídeo, chat de suporte no onboarding.
- Photon.codes, Voiceflow, LiveKit (avaliados e rejeitados).
- Branch protection técnica (GitHub Free): vale por disciplina.
