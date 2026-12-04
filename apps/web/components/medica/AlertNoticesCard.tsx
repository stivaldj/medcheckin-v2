'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

type Severity = 'critical' | 'high' | 'medium';
type Settings = {
  email_enabled: boolean;
  severities: Severity[];
  window_start: string;
  window_end: string;
};

const SEVERITY_OPTIONS: Array<{ value: Severity; label: string; hint: string }> = [
  { value: 'critical', label: 'Crítico', hint: 'queda rápida, score baixo por dias' },
  { value: 'high', label: 'Alto', hint: 'efeito adverso, resposta acima do limite alto' },
  { value: 'medium', label: 'Médio', hint: 'sem resposta, falha de entrega, tendência' },
];

/** Spec 2026-12-04 — a médica escolhe quais alertas viram e-mail e em que horário. */
export function AlertNoticesCard({
  initial,
  timezone,
  smtp,
}: {
  initial: Settings;
  timezone: string;
  smtp: boolean;
}) {
  const [s, setS] = useState<Settings>(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);

  function patch(p: Partial<Settings>) {
    setS((prev) => ({ ...prev, ...p }));
    setState('idle');
  }
  function toggle(sev: Severity, on: boolean) {
    patch({
      severities: on ? [...new Set([...s.severities, sev])] : s.severities.filter((x) => x !== sev),
    });
  }
  async function save() {
    setState('saving');
    setError(null);
    try {
      setS(await api<Settings>('/api/settings/alert-notices', { method: 'PUT', json: s }));
      setState('saved');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não foi possível salvar.');
      setState('idle');
    }
  }

  return (
    <Card data-testid="alert-notices-card">
      <CardHeader>
        <CardTitle>Avisos de alerta</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Quando surge um alerta novo, você recebe um e-mail com quantos são e de que gravidade, e o
          link para o app. O e-mail não traz nome de paciente nem dado clínico.
        </p>
        {!smtp && (
          <p className="text-destructive">E-mail não configurado neste servidor: nada é enviado.</p>
        )}
        <label className="flex items-center gap-2">
          <Checkbox
            checked={s.email_enabled}
            onCheckedChange={(v) => patch({ email_enabled: v === true })}
            data-testid="notice-enabled"
          />
          Avisar por e-mail
        </label>
        <fieldset className="space-y-2" disabled={!s.email_enabled}>
          <legend className="mb-1 font-medium">Quais alertas</legend>
          {SEVERITY_OPTIONS.map((o) => (
            <label key={o.value} className="flex items-center gap-2">
              <Checkbox
                checked={s.severities.includes(o.value)}
                onCheckedChange={(v) => toggle(o.value, v === true)}
                disabled={!s.email_enabled}
                data-testid={`notice-sev-${o.value}`}
              />
              <span>
                {o.label} <span className="text-muted-foreground">({o.hint})</span>
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="space-y-1" disabled={!s.email_enabled}>
          <legend className="mb-1 font-medium">Horário</legend>
          <div className="flex flex-wrap items-center gap-2">
            das
            <Input
              type="time"
              className="w-28"
              value={s.window_start}
              onChange={(e) => patch({ window_start: e.target.value })}
              aria-label="Início dos avisos"
              data-testid="notice-start"
            />
            às
            <Input
              type="time"
              className="w-28"
              value={s.window_end}
              onChange={(e) => patch({ window_end: e.target.value })}
              aria-label="Fim dos avisos"
              data-testid="notice-end"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Fuso {timezone}. Alerta fora do horário espera e chega num e-mail só quando o horário
            abre. Início igual ao fim = o dia todo.
          </p>
        </fieldset>
        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={state === 'saving'} data-testid="notice-save">
            {state === 'saving' ? 'Salvando…' : 'Salvar'}
          </Button>
          {state === 'saved' && (
            <span className="text-muted-foreground" data-testid="notice-saved">
              Salvo.
            </span>
          )}
          {error && <span className="text-destructive">{error}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
