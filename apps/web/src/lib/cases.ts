// Contrato de GET /cases (apps/server/src/app.ts) e leitura da API pelo painel.

export type CaseEvidence = {
  payment: { id: string; status: string; method: string };
  order: { id: string; status: string; updatedAt: string };
};

export type ExceptionCase = {
  id: number;
  rule: string;
  priority: 'critical' | 'high';
  paymentId: string;
  orderId: string;
  exposedCents: number;
  currency: string;
  evidence: CaseEvidence;
  /** Aprovação do pagamento no PSP ou, sem essa data, sua última atualização. Em UTC. */
  occurredAt: string;
};

export type Amount = { currency: string; cents: number };

export type Inconclusive = { paymentId: string; reason: string };

export type CasesResponse = {
  cases: ExceptionCase[];
  underInvestigation: Amount[];
  lastRun: { finishedAt: string; inconclusive: Inconclusive[] } | null;
};

export type CasesResult = { ok: true; data: CasesResponse } | { ok: false; error: string };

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
export async function loadCases(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<CasesResult> {
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}/cases`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return { ok: false, error: 'Sem conexão com a API.' };
  }
  if (!response.ok) return { ok: false, error: `A API respondeu HTTP ${response.status}.` };
  const body: unknown = await response.json().catch(() => undefined);
  if (!isCasesResponse(body)) {
    return { ok: false, error: 'A API respondeu em um formato inesperado.' };
  }
  return { ok: true, data: body };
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

function isCasesResponse(body: unknown): body is CasesResponse {
  if (!isObject(body)) return false;
  const { cases, underInvestigation, lastRun } = body;
  return (
    isListOf(
      cases,
      (entry) =>
        Number.isSafeInteger(entry.id) &&
        [entry.rule, entry.paymentId, entry.orderId].every(isText) &&
        (entry.priority === 'critical' || entry.priority === 'high') &&
        isMoney(entry.exposedCents, entry.currency) &&
        isDate(entry.occurredAt) &&
        isEvidence(entry.evidence),
    ) &&
    isListOf(underInvestigation, (entry) => isMoney(entry.cents, entry.currency)) &&
    (lastRun === null ||
      (isObject(lastRun) &&
        isDate(lastRun.finishedAt) &&
        isListOf(lastRun.inconclusive, (entry) => isText(entry.paymentId) && isText(entry.reason))))
  );
}
