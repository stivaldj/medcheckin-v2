# Aviso de alerta à médica fora da tela (04/12)

**Pedido:** quando surge um alerta de paciente, avisar a médica fora do app. Quais alertas avisam e
em que horário fica configurável, porque a médica decide depois.

## Decisões (defaults escolhidos sem a médica; tudo editável em Configurações)

| Item          | Default                                                                                   | Por quê                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Canal         | **e-mail** para toda usuária `doctor` da clínica                                          | O SMTP já existe (link mágico). Push para a médica exigiria inscrição no navegador dela e ficou para depois.                         |
| Quais alertas | gravidade **crítica e alta**                                                              | Os médios são de acompanhamento (sem resposta, falha de entrega, tendência) e já aparecem em Hoje.                                   |
| Horário       | **07:00–21:00** no fuso da clínica, todos os dias                                         | Alerta fora da janela espera e sai num e-mail só na abertura seguinte. Janela que cruza a meia-noite (ex.: 22:00–06:00) também vale. |
| Conteúdo      | quantidade por gravidade + link para **Hoje**; **sem nome do paciente nem valor clínico** | E-mail sai da infraestrutura da clínica (Gmail). Dado de saúde fica no app, atrás do login (LGPD).                                   |
| Agrupamento   | um e-mail por ciclo com tudo o que é novo                                                 | Evita rajada quando vários alertas nascem no mesmo ciclo.                                                                            |
| Atraso máximo | alerta com mais de 24 h nunca é avisado                                                   | Mudar a configuração (ex.: ligar "médio") não despeja histórico na caixa.                                                            |

## Como funciona

- Migration 015: `alerts.notified_at` (backfill = agora em todos os existentes, para o deploy não
  disparar e-mail de alerta antigo) e `alert_notice_settings` (uma linha por clínica; sem linha = default).
- `dispatchAlertNotices(db, now, { mailer, appBaseUrl })` no core, chamado a cada ciclo do scheduler
  depois da avaliação de alertas. Por clínica: se ligado e dentro da janela, reivindica
  (`update … set notified_at where notified_at is null returning`) os alertas abertos, das
  gravidades escolhidas, com até 24 h, e manda o e-mail. Falha no envio devolve `notified_at` a
  null (tenta no ciclo seguinte) e loga `alert_notice.failed`.
- Só alerta `open` avisa: reconhecido, resolvido ou silenciado antes da janela abrir não vira e-mail.
- Entrega at-most-once: se ao menos uma médica recebeu, o alerta conta como avisado (quem teve falha de SMTP vê no app e no log); crash entre o claim e o envio também perde o aviso, que segue no app.
- Scheduler sem SMTP: a fase é pulada e loga `alert_notice.disabled` (o resto do ciclo segue).
- Configurações → card **Avisos de alerta**: liga/desliga, gravidades, início e fim. API
  `GET/PUT /api/settings/alert-notices` (só médica; grava `alert_notices.update` na auditoria).

## Fora do escopo

Push para a médica, destinatários escolhidos à mão, regra por código de alerta.
