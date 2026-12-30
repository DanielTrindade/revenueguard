'use client';

import { useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { submitCorrection } from '@/app/actions';
import { AlertBadge } from '@/components/alert-badge';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { CorrectionInput, Outcome } from '@/lib/corrections';
import { ATTEMPT_STATE_LABEL, reasonLabel } from '@/lib/labels';

function summary(outcome: Outcome, resolved: boolean): string {
  if (outcome.kind === 'no_response') return 'Resultado incerto: o painel ficou sem resposta.';
  if (outcome.kind === 'rejected') return `Falhou, nada foi escrito. ${outcome.message}`;
  const { status, reason } = outcome;
  const state =
    status === 'applied'
      ? ATTEMPT_STATE_LABEL[resolved ? 'confirmed' : 'applied_waiting']
      : status === 'pending' || reason === 'correction_in_progress'
        ? ATTEMPT_STATE_LABEL.in_progress
        : ATTEMPT_STATE_LABEL[status];
  return reason ? `${state}. ${reasonLabel(reason)}` : `${state}.`;
}

/**
 * Pede a confirmação e envia a correção pelo servidor do painel. Com `consult`, só reenvia a chave
 * de uma tentativa em aberto, que o servidor relê sem escrever de novo.
 */
export function CorrectionAction({
  caseId,
  attemptKey,
  orderId,
  amount,
  cancelled,
  consult,
  blocked = false,
  resolved = false,
}: {
  caseId: number;
  attemptKey: string;
  orderId: string;
  amount: string;
  cancelled: boolean;
  consult?: { approvedBy: string };
  /** Sem ação a oferecer: só o resultado do que acabou de ser enviado. */
  blocked?: boolean;
  /** Caso já resolvido pela coleta: uma baixa aplicada está confirmada. */
  resolved?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [sent, setSent] = useState<{ input: CorrectionInput; outcome?: Outcome }>();
  const [pending, startTransition] = useTransition();
  const sending = useRef(false);
  const status = useRef<HTMLDivElement>(null);

  function send(input: CorrectionInput) {
    if (sending.current) return;
    sending.current = true;
    setSent({ input });
    startTransition(async () => {
      // A chamada ao painel também pode se perder no caminho.
      const outcome = await submitCorrection(input).catch((): Outcome => ({ kind: 'no_response' }));
      sending.current = false;
      setSent({ input, outcome });
      // O aviso continua visível mesmo que o caso saia da lista.
      toast(`Pedido ${orderId}: ${summary(outcome, resolved)}`);
      status.current?.focus();
    });
  }

  const outcome = sent?.outcome;
  // A consulta pendente só vale para a chave atual; depois de encerrada, vale o que foi gravado.
  const unanswered =
    sent?.input.key === attemptKey &&
    (outcome?.kind === 'no_response' ||
      (outcome?.kind === 'recorded' && outcome.reason === 'correction_in_progress'));
  const retry = consult
    ? { caseId, key: attemptKey, approvedBy: consult.approvedBy }
    : unanswered
      ? sent?.input
      : undefined;

  return (
    <div className="flex flex-col items-start gap-2">
      <div ref={status} role="status" tabIndex={-1} className="rounded-md empty:hidden">
        {pending ? (
          <p>Em andamento: aguardando a resposta…</p>
        ) : outcome?.kind === 'no_response' ? (
          <div className="flex flex-col items-start gap-1">
            <AlertBadge>{ATTEMPT_STATE_LABEL.uncertain}</AlertBadge>
            <p>
              O painel ficou sem resposta. Consulte de novo: a mesma chave é reenviada e faz no
              máximo uma escrita.
            </p>
          </div>
        ) : outcome ? (
          <p>{summary(outcome, resolved)}</p>
        ) : null}
      </div>

      {retry ? (
        <Button variant="outline" disabled={pending} onClick={() => send(retry)}>
          Consultar novamente
        </Button>
      ) : blocked ? null : (
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogTrigger render={<Button disabled={pending} />}>
            Dar baixa no pedido {orderId}
          </AlertDialogTrigger>
          <AlertDialogContent
            finalFocus={() => (sending.current ? status.current : true)}
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
          >
            <form
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const approvedBy = name.trim();
                setInvalid(!approvedBy);
                if (!approvedBy) return;
                setOpen(false);
                send({ caseId, key: attemptKey, approvedBy });
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>Confirmar a baixa do pedido {orderId}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Pedido {orderId}, no valor de {amount}, será marcado como pago na loja simulada.
                  {cancelled && ' Ele está cancelado e será reativado.'}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <Field data-invalid={invalid}>
                <FieldLabel htmlFor={`approver-${caseId}`}>Seu nome (quem aprova)</FieldLabel>
                <Input
                  id={`approver-${caseId}`}
                  value={name}
                  maxLength={100}
                  autoComplete="name"
                  aria-invalid={invalid}
                  aria-describedby={`approver-${caseId}-help`}
                  onChange={(event) => setName(event.target.value)}
                />
                <FieldDescription id={`approver-${caseId}-help`}>
                  Gravado como declarado, sem verificação.
                </FieldDescription>
                {invalid && <FieldError>Informe o nome para aprovar.</FieldError>}
              </Field>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <Button type="submit">Aprovar baixa de {amount}</Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
