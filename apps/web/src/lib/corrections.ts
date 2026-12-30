// Regras do painel para a correção: chave, estados e chamada à API.
// Desenho: docs/correcao-no-simulador.md ("Aprovação pelo painel").

import {
  ATTEMPT_STATUSES,
  type Attempt,
  type AttemptStatus,
  type CasesResponse,
  type ExceptionCase,
} from './cases';

/** Recusas que a API registra sem consumir a chave. */
const KEEPS_KEY = new Set(['idempotency_key_reused', 'correction_in_progress']);

const consuming = (attempts: Attempt[]) =>
  attempts.filter((attempt) => !KEEPS_KEY.has(attempt.reason ?? ''));

export const isUnfinished = ({ status }: { status: AttemptStatus }) =>
  status === 'pending' || status === 'uncertain';

export const unfinishedAttempt = (attempts: Attempt[]) =>
  consuming(attempts).findLast(isUnfinished);

/**
 * A chave vem do que está gravado: clique duplo, recarga, voltar ou resposta perdida repetem a
 * mesma, e só uma tentativa encerrada leva à seguinte.
 */
export function attemptKey(caseId: number, attempts: Attempt[]): string {
  const used = consuming(attempts);
  return used.findLast(isUnfinished)?.idempotencyKey ?? `painel-${caseId}-${used.at(-1)?.id ?? 0}`;
}

export type BlockReason =
  | 'unknown_rule'
  | 'refund_rule'
  | 'applied_waiting'
  | 'settled_waiting'
  | 'stale_evidence'
  | 'partial_refund'
  | 'cancelled_with_transaction'
  | 'order_has_unfinished';

export type Proposal =
  | { kind: 'offer' }
  /** Há tentativa em aberto: só reler o resultado, com a chave dela. */
  | { kind: 'consult'; attempt: Attempt }
  | { kind: 'blocked'; reason: BlockReason };

export function propose(
  item: ExceptionCase,
  {
    staleReason,
    lastRun,
    cases,
  }: {
    staleReason: string | undefined;
    lastRun: CasesResponse['lastRun'];
    cases: ExceptionCase[];
  },
): Proposal {
  const open = unfinishedAttempt(item.corrections);
  if (open) return { kind: 'consult', attempt: open };

  const blocked = (reason: BlockReason) => ({ kind: 'blocked', reason }) as const;
  // Antes de mandar registrar o reembolso: a evidência dele precisa estar valendo.
  if (item.rule === 'refund_not_reflected') {
    return blocked(staleReason ? 'stale_evidence' : 'refund_rule');
  }
  if (item.rule !== 'paid_without_settlement') return blocked('unknown_rule');
  if (item.corrections.some(({ status }) => status === 'applied')) {
    return blocked('applied_waiting');
  }
  // Depois de uma coleta que ainda deixa o caso aberto, a ação volta a fazer sentido.
  const last = consuming(item.corrections).at(-1);
  if (
    last?.status === 'already_settled' &&
    (!lastRun || Date.parse(lastRun.finishedAt) <= Date.parse(last.finishedAt ?? last.requestedAt))
  ) {
    return blocked('settled_waiting');
  }
  if (staleReason) return blocked('stale_evidence');
  if (item.refundedCents > 0) return blocked('partial_refund');
  // A API sempre recusa reativar o pedido cancelado que registra a transação de outra cobrança.
  const { orderTransactionId: transaction, paymentId } = item;
  if (item.evidence.order.status === 'cancelled' && transaction && transaction !== paymentId) {
    return blocked('cancelled_with_transaction');
  }
  const sibling = cases.some(
    (other) =>
      other.id !== item.id &&
      other.orderId === item.orderId &&
      unfinishedAttempt(other.corrections),
  );
  return sibling ? blocked('order_has_unfinished') : { kind: 'offer' };
}

export type AttemptState =
  | 'in_progress'
  | 'applied_waiting'
  | 'confirmed'
  | 'applied_unconfirmed'
  | 'already_settled'
  | 'refused'
  | 'failed'
  | 'uncertain';

export function attemptState(
  { status }: { status: AttemptStatus },
  item: Pick<ExceptionCase, 'status' | 'reconciledCents'>,
): AttemptState {
  if (status === 'pending') return 'in_progress';
  if (status !== 'applied') return status;
  if (item.status !== 'resolved') return 'applied_waiting';
  return item.reconciledCents === null ? 'applied_unconfirmed' : 'confirmed';
}

export type Attribution =
  /** A coleta confirmou a baixa feita pela correção. */
  | 'reconciled'
  /** Houve correção aplicada, mas a coleta não a confirma. */
  | 'unconfirmed'
  | 'settled_otherwise'
  /** A loja cancelou o pedido que já tinha a baixa deste pagamento. */
  | 'cancelled_after_settlement'
  | 'payment_not_effective'
  /** Caso de reembolso: a loja passou a mostrá-lo ou deixou de contar a venda como paga. */
  | 'refund_closed';

/** O que conta como reconciliado é decidido pelo servidor, em `reconciledCents`. */
export function attribution(item: ExceptionCase): Attribution {
  if (item.reconciledCents !== null) return 'reconciled';
  if (item.rule === 'refund_not_reflected') return 'refund_closed';
  if (item.resolution === 'cancelled_after_settlement') return item.resolution;
  if (item.resolution !== 'order_settled') return 'payment_not_effective';
  return item.corrections.some(({ status }) => status === 'applied')
    ? 'unconfirmed'
    : 'settled_otherwise';
}

/**
 * Status do pedido que uma tentativa leu depois da última coleta e que difere da evidência, que
 * então está desatualizada.
 */
export function readAfterCollection(
  item: ExceptionCase,
  lastRun: CasesResponse['lastRun'],
): { status: string; at: string } | undefined {
  if (!lastRun) return undefined;
  for (const attempt of item.corrections.toReversed()) {
    const status = attempt.orderStatusAfter ?? attempt.orderStatusBefore;
    const at = attempt.finishedAt ?? attempt.requestedAt;
    if (status && Date.parse(at) > Date.parse(lastRun.finishedAt)) {
      return status === item.evidence.order.status ? undefined : { status, at };
    }
  }
  return undefined;
}

export type CorrectionInput = { caseId: number; key: string; approvedBy: string };

export type Outcome =
  /** A API registrou a tentativa. */
  | { kind: 'recorded'; status: AttemptStatus; reason: string | null }
  /** Recusada antes de qualquer registro: nada foi escrito. */
  | { kind: 'rejected'; message: string }
  /** Sem resposta confiável: a escrita pode ter saído. */
  | { kind: 'no_response' };

/**
 * O que ainda vale mostrar do último envio. A dúvida sobre uma chave deixa de valer quando a tela
 * passa a ter outra tentativa como atual; um resultado encerrado continua visível.
 */
export function visibleOutcome(
  sent: { input: CorrectionInput; outcome?: Outcome } | undefined,
  currentKey: string,
): Outcome | undefined {
  const outcome = sent?.outcome;
  if (!sent || !outcome || sent.input.key === currentKey) return outcome;
  return isOpenOutcome(outcome) ? undefined : outcome;
}

/** Envio sem resultado conhecido: só cabe consultar de novo. */
export function isOpenOutcome(outcome: Outcome): boolean {
  if (outcome.kind === 'no_response') return true;
  if (outcome.kind === 'rejected') return false;
  return isUnfinished(outcome) || outcome.reason === 'correction_in_progress';
}

/** Os mesmos limites da API, para recusar a entrada antes de chamar. */
export function parseInput(input: unknown): CorrectionInput | null {
  if (typeof input !== 'object' || input === null) return null;
  const { caseId, key, approvedBy } = input as Record<string, unknown>;
  if (!Number.isSafeInteger(caseId) || (caseId as number) < 1) return null;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{8,200}$/.test(key)) return null;
  // Como na API, o limite de tamanho vale antes de aparar os espaços.
  if (typeof approvedBy !== 'string' || [...approvedBy].length > 100) return null;
  if (!approvedBy.trim() || /\p{Cc}/u.test(approvedBy)) return null;
  return { caseId: caseId as number, key, approvedBy: approvedBy.trim() };
}

/** A API pode reler a loja com novas tentativas antes de responder. */
const TIMEOUT_MS = 30_000;

/** Uma única chamada, feita pelo servidor do painel, sem `Origin`. Nunca lança. */
export async function sendCorrection(
  baseUrl: string,
  { caseId, key, approvedBy }: CorrectionInput,
  { fetcher = fetch, timeoutMs = TIMEOUT_MS }: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<Outcome> {
  let status: number;
  let body: unknown;
  try {
    const response = await fetcher(`${baseUrl}/cases/${caseId}/corrections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ approvedBy }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    body = await response.json().catch(() => undefined);
  } catch {
    return { kind: 'no_response' };
  }

  const record = (body as { correction?: Record<string, unknown> } | null | undefined)?.correction;
  if (
    record &&
    record.caseId === caseId &&
    record.idempotencyKey === key &&
    (ATTEMPT_STATUSES as readonly unknown[]).includes(record.status) &&
    (record.reason === null || typeof record.reason === 'string')
  ) {
    return { kind: 'recorded', status: record.status as AttemptStatus, reason: record.reason };
  }
  if (!record && status >= 400 && status < 500) {
    return { kind: 'rejected', message: `A API recusou a solicitação (HTTP ${status}).` };
  }
  return { kind: 'no_response' };
}
