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
import {
  type AttemptState,
  type CorrectionInput,
  isOpenOutcome,
  type Outcome,
  visibleOutcome,
} from '@/lib/corrections';
import { ATTEMPT_STATE_LABEL, reasonLabel } from '@/lib/labels';

/** Resultado de um envio em selo, texto e se merece destaque. */
function describe(outcome: Outcome, appliedState: AttemptState) {
  if (outcome.kind === 'no_response') {
    return {
      alert: true,
      state: ATTEMPT_STATE_LABEL.uncertain,
      detail:
        'O painel ficou sem resposta. Consulte de novo: a mesma chave é reenviada e faz no máximo uma escrita.',
    };
  }
  if (outcome.kind === 'rejected') {
    return {
      alert: true,
      state: ATTEMPT_STATE_LABEL.failed,
      detail: `Nada foi escrito. ${outcome.message}`,
    };
  }
  const { status, reason } = outcome;
  const state: AttemptState =
    status === 'applied'
      ? appliedState
      : status === 'pending' || reason === 'correction_in_progress'
        ? 'in_progress'
        : status;
  const next =
    state === 'applied_waiting'
      ? 'O caso sai da fila quando a coleta confirmar a baixa.'
      : state === 'uncertain' || state === 'in_progress'
        ? 'Consulte de novo com a mesma chave.'
        : '';
  return {
    alert: state === 'refused' || state === 'failed' || state === 'uncertain',
    state: ATTEMPT_STATE_LABEL[state],
    detail: [reason && reasonLabel(reason), next].filter(Boolean).join(' '),
  };
}

/** Botões com ID ou valor longo quebram a linha em vez de passar da borda. */
const WRAPPING = 'h-auto min-h-8 min-w-0 max-w-full shrink whitespace-normal py-1 wrap-anywhere';

/**
 * Ação de um caso: pede a confirmação e envia pelo servidor do painel. Com `consult`, só reenvia a
 * chave de uma tentativa em aberto, que o servidor relê sem escrever de novo.
 */
export function CorrectionAction({
  caseId,
  attemptKey,
  orderId,
  amount,
  cancelled,
  consult,
  canOffer,
  title,
  explanation,
  appliedState = 'applied_waiting',
}: {
  caseId: number;
  attemptKey: string;
  orderId: string;
  amount: string;
  cancelled: boolean;
  consult?: { approvedBy: string };
  canOffer: boolean;
  title: string | undefined;
  /** Por que há ou não há ação; dá lugar ao resultado do envio, para não repetir. */
  explanation: string | undefined;
  /** Como chamar uma baixa aplicada: depende de a coleta já a ter confirmado. */
  appliedState?: AttemptState;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [sent, setSent] = useState<{ input: CorrectionInput; outcome?: Outcome }>();
  const [pending, startTransition] = useTransition();
  const sending = useRef(false);
  /** O diálogo fechou por envio. A resposta pode chegar antes de ele terminar de fechar. */
  const submitted = useRef(false);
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
      const { state, detail } = describe(outcome, appliedState);
      // Em caso já resolvido, só o cartão redesenhado sabe se a coleta confirma a baixa.
      const neutral =
        appliedState !== 'applied_waiting' &&
        outcome.kind === 'recorded' &&
        outcome.status === 'applied';
      toast(
        neutral
          ? `Pedido ${orderId}: a tentativa foi concluída como aplicada. Veja o cartão.`
          : `Pedido ${orderId}: ${state}. ${detail}`,
      );
      status.current?.focus();
    });
  }

  const outcome = visibleOutcome(sent, attemptKey);
  const unanswered =
    sent?.input.key === attemptKey && outcome !== undefined && isOpenOutcome(outcome);
  const retry = consult
    ? { caseId, key: attemptKey, approvedBy: consult.approvedBy }
    : unanswered
      ? sent?.input
      : undefined;
  const result = outcome && describe(outcome, appliedState);
  const visible = Boolean(title || result || pending);

  return (
    <section
      className={visible ? 'flex flex-col items-start gap-2 rounded-lg border p-3' : 'contents'}
    >
      {title && (
        <h4 className="font-medium">
          {retry && !consult ? 'Tentativa sem resultado confirmado' : title}
        </h4>
      )}
      {!pending && !result && explanation && <p>{explanation}</p>}
      {/* Sempre no documento: recebe o foco e anuncia o resultado. */}
      <div
        ref={status}
        role="status"
        tabIndex={-1}
        className="-mx-1 flex flex-col items-start gap-1 rounded-md px-1 py-0.5 empty:hidden"
      >
        {pending ? (
          <p>Em andamento: aguardando a resposta…</p>
        ) : result?.alert ? (
          <>
            <AlertBadge>{result.state}</AlertBadge>
            {result.detail && <p>{result.detail}</p>}
          </>
        ) : result ? (
          <p>
            {result.state}. {result.detail}
          </p>
        ) : null}
      </div>

      {retry ? (
        <Button variant="outline" disabled={pending} onClick={() => send(retry)}>
          Consultar novamente
        </Button>
      ) : !canOffer ? null : (
        <AlertDialog
          open={open}
          onOpenChange={(next) => {
            if (next) submitted.current = false;
            setOpen(next);
            setInvalid(false);
          }}
        >
          <AlertDialogTrigger render={<Button disabled={pending} className={WRAPPING} />}>
            Dar baixa no pedido {orderId}
          </AlertDialogTrigger>
          <AlertDialogContent
            finalFocus={() => (submitted.current ? status.current : true)}
            className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto wrap-anywhere"
          >
            <form
              className="flex min-w-0 flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const approvedBy = name.trim();
                setInvalid(!approvedBy);
                if (!approvedBy) return;
                submitted.current = true;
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
              {/* No celular, a ordem visual segue a do Tab. */}
              <AlertDialogFooter className="flex-col">
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <Button type="submit" className={WRAPPING}>
                  Aprovar baixa de {amount}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
