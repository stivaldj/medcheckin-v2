'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/client';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

/** D41 — sair do acompanhamento: diz o que acontece, pede confirmação explícita, e só então sai. */
export function OptOutView() {
  const [confirmado, setConfirmado] = useState(false);
  const [estado, setEstado] = useState<'idle' | 'saindo' | 'saiu'>('idle');
  const [erro, setErro] = useState<string | null>(null);

  async function sair() {
    setEstado('saindo');
    setErro(null);
    try {
      await api('/api/p/opt-out', { method: 'POST', json: { confirmar: true } });
      setEstado('saiu');
    } catch (e) {
      setErro(e instanceof ApiError ? e.message : 'Não foi possível sair agora. Tente de novo.');
      setEstado('idle');
    }
  }

  if (estado === 'saiu')
    return (
      <div className="space-y-3 py-6" data-testid="opt-out-done">
        <h1 className="text-xl font-semibold tracking-tight">Você saiu do acompanhamento</h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          Não vamos mais mandar lembretes nem check-ins para este celular. A médica foi avisada.
          Para voltar, fale com a médica: ela manda um link novo e retoma o acompanhamento.
        </p>
      </div>
    );

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">Sair do acompanhamento</h1>
      <ul className="list-disc space-y-2 pl-5 text-[15px] leading-relaxed">
        <li>Os lembretes de remédio e os check-ins param de chegar.</li>
        <li>Este celular sai da conta. O link que você recebeu deixa de funcionar.</li>
        <li>A médica é avisada de que você saiu.</li>
        <li>
          O que você já respondeu continua no prontuário, que a clínica é obrigada a guardar. Se
          quiser que seus dados sejam apagados, peça à médica.
        </li>
        <li>Para voltar, fale com a médica: ela manda um link novo e retoma o acompanhamento.</li>
      </ul>
      <label className="flex items-start gap-3 text-[15px]">
        <Checkbox
          checked={confirmado}
          onCheckedChange={(v) => setConfirmado(v === true)}
          className="mt-0.5"
          data-testid="opt-out-confirm"
        />
        Entendi e quero sair do acompanhamento.
      </label>
      {erro && <p className="text-sm text-destructive">{erro}</p>}
      <div className="flex flex-col gap-3">
        <Button
          variant="destructive"
          className="h-12 text-base"
          disabled={!confirmado || estado === 'saindo'}
          onClick={sair}
          data-testid="opt-out-submit"
        >
          {estado === 'saindo' ? 'Saindo…' : 'Sair do acompanhamento'}
        </Button>
        <Link
          href="/p/hoje"
          className={buttonVariants({ variant: 'outline', className: 'h-12 text-base' })}
        >
          Voltar
        </Link>
      </div>
    </div>
  );
}
