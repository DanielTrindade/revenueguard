// Contrato de GET /cases (apps/server/src/app.ts) e leitura da API pelo painel.

/** `refundedCents` só vem nos casos de reembolso não refletido. */
export type CaseEvidence = {
  payment: { id: string; status: string; method: string; refundedCents?: number };
  order: { id: string; status: string; updatedAt: string; refundedCents?: number };
  /** Saldo de outras cobranças do pedido, já descontado do valor exposto. */
  otherPaid?: { id: string; cents: number }[];
};

export const ATTEMPT_STATUSES = [
  'pending',
  'uncertain',
  'applied',
  'already_settled',
  'refused',
  'failed',
] as const;

export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** Uma linha da auditoria de correções de um caso. */
export type Attempt = {
  id: number;
  idempotencyKey: string;
  /** Nome declarado por quem aprovou. */
  approvedBy: string;
  status: AttemptStatus;
  reason: string | null;
  requestedAt: string;
  finishedAt: string | null;
  orderStatusBefore: string | null;
  orderStatusAfter: string | null;
};

export type ExceptionCase = {
  id: number;
  rule: string;
  status: 'open' | 'investigating' | 'resolved';
  priority: 'critical' | 'high';
  paymentId: string;
  orderId: string;
  exposedCents: number;
  currency: string;
  /** Reembolso do pagamento na última coleta. */
  refundedCents: number;
  /** Transação registrada no pedido na última coleta; vazia se não houver. */
  orderTransactionId: string;
  evidence: CaseEvidence;
  /** Aprovação do pagamento no PSP ou, sem essa data, sua última atualização. Em UTC. */
  occurredAt: string;
  resolvedAt: string | null;
  resolution: string | null;
  /** Quanto a coleta confirma ter sido baixado pela correção; `null` se nada. */
  reconciledCents: number | null;
  /** Em ordem de solicitação. */
  corrections: Attempt[];
};

export type Amount = { currency: string; cents: number };

export type Inconclusive = { paymentId: string; reason: string };

export type CasesResponse = {
  cases: ExceptionCase[];
  underInvestigation: Amount[];
  /** Confirmado pela coleta depois de uma correção aplicada. Não é receita recuperada. */
  reconciled: Amount[];
  lastRun: { finishedAt: string; inconclusive: Inconclusive[] } | null;
};

export type CasesResult =
  | { ok: true; data: CasesResponse }
  /** `answered` indica que a API respondeu, ainda que com erro. */
  | { ok: false; error: string; answered: boolean };

export type PanelState = 'unavailable' | 'never_checked' | 'no_cases' | 'no_cases_stale' | 'cases';

/** O ciclo padrão do worker é de 3 minutos; passou disto, a fila pode estar desatualizada. */
export const STALE_RUN_MS = 15 * 60_000;

export function isRunStale(finishedAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(finishedAt) > STALE_RUN_MS;
}

/**
 * Motivo por que a última verificação não reavaliou o caso. O servidor o mantém aberto com os
 * dados antigos, então a evidência exibida pode não valer mais.
 */
export function staleEvidenceReason(
  item: ExceptionCase,
  lastRun: CasesResponse['lastRun'],
): string | undefined {
  return lastRun?.inconclusive.find(({ paymentId }) => paymentId === item.paymentId)?.reason;
}

export function panelState(result: CasesResult, now: Date): PanelState {
  if (!result.ok) return 'unavailable';
  if (result.data.cases.length > 0) return 'cases';
  const { lastRun } = result.data;
  if (!lastRun) return 'never_checked';
  return isRunStale(lastRun.finishedAt, now) ? 'no_cases_stale' : 'no_cases';
}

/** Nunca lança: qualquer falha vira um resultado de erro, que não se confunde com fila vazia. */
async function readCases(url: string, fetcher: typeof fetch): Promise<CasesResult> {
  const offline = { ok: false, error: 'Sem conexão com a API.', answered: false } as const;
  let response: Response;
  try {
    response = await fetcher(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  } catch {
    return offline;
  }
  if (!response.ok) {
    return { ok: false, error: `A API respondeu HTTP ${response.status}.`, answered: true };
  }
  // Ler e interpretar em separado: timeout ou queda no meio do corpo não é erro de formato.
  let text: string;
  try {
    text = await response.text();
  } catch {
    return offline;
  }
  const body = parseJson(text);
  if (!isCasesResponse(body)) {
    return { ok: false, error: 'A API respondeu em um formato inesperado.', answered: true };
  }
  return { ok: true, data: body };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A API local, na porta `API_PORT`. */
export const apiUrl = () => `http://127.0.0.1:${process.env.API_PORT || 4000}`;

/** Casos resolvidos, do mais recente para o mais antigo. */
export async function loadResolved(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<CasesResult> {
  const result = await readCases(`${baseUrl}/cases?status=resolved`, fetcher);
  if (!result.ok) return result;
  const resolvedAt = (item: ExceptionCase) => Date.parse(item.resolvedAt ?? item.occurredAt);
  const cases = result.data.cases.toSorted((a, b) => resolvedAt(b) - resolvedAt(a) || b.id - a.id);
  return { ok: true, data: { ...result.data, cases } };
}

/**
 * A mesma ordem de GET /cases, para intercalar as duas listas. Centavos de moedas diferentes não se
 * comparam: o valor só ordena dentro da mesma moeda.
 */
function byPriority(a: ExceptionCase, b: ExceptionCase): number {
  return (
    Number(b.priority === 'critical') - Number(a.priority === 'critical') ||
    a.currency.localeCompare(b.currency) ||
    b.exposedCents - a.exposedCents ||
    a.id - b.id
  );
}

/** Lê os casos abertos e os em investigação. Se uma leitura falhar, não há lista parcial. */
export async function loadCases(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<CasesResult> {
  const [open, investigating] = await Promise.all([
    readCases(`${baseUrl}/cases`, fetcher),
    readCases(`${baseUrl}/cases?status=investigating`, fetcher),
  ]);
  if (!open.ok) return open;
  if (!investigating.ok) return investigating;
  // Um caso que muda de estado entre as duas leituras pode vir nas duas.
  const byId = new Map(
    [...open.data.cases, ...investigating.data.cases].map((item) => [item.id, item]),
  );
  return { ok: true, data: { ...open.data, cases: [...byId.values()].sort(byPriority) } };
}

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const isText = (value: unknown) => typeof value === 'string';
const isDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isListOf = (value: unknown, item: (entry: Fields) => boolean) =>
  Array.isArray(value) && value.every((entry) => isObject(entry) && item(entry));

function isMoney(cents: unknown, currency: unknown) {
  return (
    Number.isSafeInteger(cents) &&
    (cents as number) >= 0 &&
    typeof currency === 'string' &&
    /^[A-Z]{3}$/.test(currency)
  );
}

function isEvidence(value: unknown) {
  if (!isObject(value) || !isObject(value.payment) || !isObject(value.order)) return false;
  const { payment, order } = value;
  return (
    [payment.id, payment.status, payment.method, order.id, order.status].every(isText) &&
    isDate(order.updatedAt)
  );
}

const isTextOrNull = (value: unknown) => value === null || isText(value);
const isDateOrNull = (value: unknown) => value === null || isDate(value);

function isAttempt(entry: Fields) {
  return (
    Number.isSafeInteger(entry.id) &&
    [entry.idempotencyKey, entry.approvedBy].every(isText) &&
    (ATTEMPT_STATUSES as readonly unknown[]).includes(entry.status) &&
    isDate(entry.requestedAt) &&
    isDateOrNull(entry.finishedAt) &&
    [entry.reason, entry.orderStatusBefore, entry.orderStatusAfter].every(isTextOrNull)
  );
}

function isCasesResponse(body: unknown): body is CasesResponse {
  if (!isObject(body)) return false;
  const { cases, underInvestigation, reconciled, lastRun } = body;
  return (
    isListOf(
      cases,
      (entry) =>
        Number.isSafeInteger(entry.id) &&
        [entry.rule, entry.paymentId, entry.orderId].every(isText) &&
        ['open', 'investigating', 'resolved'].includes(entry.status as string) &&
        (entry.priority === 'critical' || entry.priority === 'high') &&
        isMoney(entry.exposedCents, entry.currency) &&
        isMoney(entry.refundedCents, entry.currency) &&
        typeof entry.orderTransactionId === 'string' &&
        isDateOrNull(entry.resolvedAt) &&
        isTextOrNull(entry.resolution) &&
        (entry.reconciledCents === null || isMoney(entry.reconciledCents, entry.currency)) &&
        isListOf(entry.corrections, isAttempt) &&
        isDate(entry.occurredAt) &&
        isEvidence(entry.evidence),
    ) &&
    isListOf(underInvestigation, (entry) => isMoney(entry.cents, entry.currency)) &&
    isListOf(reconciled, (entry) => isMoney(entry.cents, entry.currency)) &&
    (lastRun === null ||
      (isObject(lastRun) &&
        isDate(lastRun.finishedAt) &&
        isListOf(lastRun.inconclusive, (entry) => isText(entry.paymentId) && isText(entry.reason))))
  );
}
