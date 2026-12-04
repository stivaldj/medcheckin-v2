'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/client';
import { Button } from '@/components/ui/button';

export function PatientHeaderActions({ patientId, status }: { patientId: string; status: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  async function sendNow() {
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      await api(`/api/patients/${patientId}/checkin-now`, { method: 'POST', json: {} });
      setSent(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Erro');
    } finally {
      setBusy(false);
    }
  }
  async function setStatus(next: 'active' | 'paused' | 'discharged') {
    if (
      next === 'discharged' &&
      !confirm('Dar alta encerra envios e o acesso do respondente. Confirmar?')
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/patients/${patientId}`, { method: 'PATCH', json: { status: next } });
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Erro');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === 'active' && (
        <Button disabled={busy} onClick={sendNow} data-testid="checkin-now">
          Enviar check-in agora
        </Button>
      )}
      {status === 'active' && (
        <Button variant="outline" disabled={busy} onClick={() => setStatus('paused')}>
          Pausar envios
        </Button>
      )}
      {status === 'paused' && (
        <Button variant="outline" disabled={busy} onClick={() => setStatus('active')}>
          Retomar envios
        </Button>
      )}
      {status !== 'discharged' && (
        <Button variant="ghost" disabled={busy} onClick={() => setStatus('discharged')}>
          Dar alta
        </Button>
      )}
      {sent && (
        <span className="text-sm text-muted-foreground" data-testid="checkin-now-ok">
          Enviando: chega ao celular em até 1 minuto (fora do horário de silêncio).
        </span>
      )}
      {error && (
        <span className="text-sm text-destructive" data-testid="checkin-now-error">
          {error}
        </span>
      )}
    </div>
  );
}
