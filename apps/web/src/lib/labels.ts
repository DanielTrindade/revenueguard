import type { ExceptionCase } from './cases';

// Valores desconhecidos aparecem como vieram da fonte, em vez de ganharem um texto inventado.
const label = (labels: Record<string, string>, value: string) =>
  Object.hasOwn(labels, value) ? (labels[value] as string) : value;

const ORDER_STATUS: Record<string, string> = {
  pending: 'pendente',
  'on-hold': 'aguardando',
  failed: 'falhou',
  cancelled: 'cancelado',
};

const PAYMENT_STATUS: Record<string, string> = { approved: 'aprovado' };

const METHOD: Record<string, string> = { pix: 'Pix', bolbradesco: 'Boleto (Bradesco)' };

const INCONCLUSIVE: Record<string, string> = {
  no_order_reference: 'O pagamento não tem referência a um pedido da loja.',
  order_not_found: 'O pedido referenciado pelo pagamento não foi encontrado.',
  amount_mismatch: 'O valor ou a moeda do pagamento não confere com o pedido.',
  order_status_unknown: 'O pedido está em um status que a regra não reconhece.',
};

export const orderStatusLabel = (status: string) => label(ORDER_STATUS, status);
export const paymentStatusLabel = (status: string) => label(PAYMENT_STATUS, status);
export const methodLabel = (method: string) => label(METHOD, method);
export const inconclusiveLabel = (reason: string) => label(INCONCLUSIVE, reason);

export const PRIORITY_LABEL: Record<ExceptionCase['priority'], string> = {
  critical: 'Prioridade crítica',
  high: 'Prioridade alta',
};

export function caseReason({ rule, evidence }: ExceptionCase): string {
  if (rule !== 'paid_without_settlement') return `Divergência apontada pela regra ${rule}.`;
  if (evidence.order.status === 'cancelled') {
    return 'Pagamento aprovado no Mercado Pago, mas o pedido foi cancelado na loja.';
  }
  const status = orderStatusLabel(evidence.order.status);
  return `Pagamento aprovado no Mercado Pago, mas o pedido segue sem baixa na loja (status: ${status}).`;
}
