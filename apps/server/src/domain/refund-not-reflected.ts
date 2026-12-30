import { SETTLED, UNSETTLED } from './paid-without-settlement.ts';
import type { Order, Payment } from './types.ts';

export const REFUND_RULE = 'refund_not_reflected';

export type RefundVerdict =
  /** Não há o que apontar; `reason` explica por que um caso aberto pode ser encerrado. */
  | {
      kind: 'ok';
      reason: 'no_refund' | 'refund_reflected' | 'order_cancelled' | 'order_not_settled';
    }
  /** Devolvido há pouco: a loja ainda pode registrar. */
  | { kind: 'waiting' }
  /** Falta evidência para afirmar que há divergência. */
  | {
      kind: 'inconclusive';
      reason:
        | 'refund_status_unclear'
        | 'no_order_reference'
        | 'order_not_found'
        | 'order_status_unknown'
        | 'amount_mismatch'
        | 'refund_other_charge'
        | 'order_refunds_unknown';
    }
  | { kind: 'divergent'; priority: 'high'; exposedCents: number };

/**
 * Pagamento reembolsado no PSP e a loja ainda conta a venda como paga. A loja mostra o reembolso
 * pelo status `refunded` ou pelos reembolsos registrados no pedido. Pedido cancelado ou sem baixa
 * não conta como venda paga, então não há o que apontar.
 */
export function evaluateRefund(
  payment: Payment,
  order: Order | undefined,
  { now, toleranceMs }: { now: Date; toleranceMs: number },
): RefundVerdict {
  const refundedCents =
    payment.status === 'refunded'
      ? payment.amountCents
      : Math.min(payment.refundedCents, payment.amountCents);
  if (refundedCents <= 0) return { kind: 'ok', reason: 'no_refund' };
  // Contestação ou mediação não é reembolso feito: nem abre caso, nem encerra um aberto.
  if (payment.status !== 'approved' && payment.status !== 'refunded') {
    return { kind: 'inconclusive', reason: 'refund_status_unclear' };
  }
  if (!payment.orderExternalId) return { kind: 'inconclusive', reason: 'no_order_reference' };
  if (!order) return { kind: 'inconclusive', reason: 'order_not_found' };
  if (order.status === 'refunded') return { kind: 'ok', reason: 'refund_reflected' };
  if (order.status === 'cancelled') return { kind: 'ok', reason: 'order_cancelled' };
  if (UNSETTLED.has(order.status)) return { kind: 'ok', reason: 'order_not_settled' };
  if (!SETTLED.has(order.status)) return { kind: 'inconclusive', reason: 'order_status_unknown' };
  if (order.currency !== payment.currency) {
    return { kind: 'inconclusive', reason: 'amount_mismatch' };
  }
  if (order.refundedCents !== null && order.refundedCents >= refundedCents) {
    return { kind: 'ok', reason: 'refund_reflected' };
  }
  // A devolução de uma cobrança que não deu a baixa (ex.: duplicada) não muda o pedido.
  if (order.transactionId !== payment.externalId) {
    return { kind: 'inconclusive', reason: 'refund_other_charge' };
  }
  if (order.totalCents !== payment.amountCents) {
    return { kind: 'inconclusive', reason: 'amount_mismatch' };
  }
  if (order.refundedCents === null) {
    return { kind: 'inconclusive', reason: 'order_refunds_unknown' };
  }
  // O PSP não informa a data do reembolso; a última atualização do pagamento é a referência.
  if (now.getTime() - payment.updatedAt.getTime() < toleranceMs) return { kind: 'waiting' };
  return { kind: 'divergent', priority: 'high', exposedCents: refundedCents - order.refundedCents };
}
