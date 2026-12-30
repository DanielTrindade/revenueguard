import type { Order, Payment } from './types.ts';

export const RULE = 'paid_without_settlement';

export type Verdict =
  /** Não há o que apontar; `reason` explica por que um caso aberto pode ser encerrado. */
  | { kind: 'ok'; reason: 'order_settled' | 'cancelled_after_settlement' | 'payment_not_effective' }
  /** Aprovado há pouco: o aviso do gateway ainda pode chegar. */
  | { kind: 'waiting' }
  /** Falta evidência para afirmar que há divergência. */
  | {
      kind: 'inconclusive';
      reason: 'no_order_reference' | 'order_not_found' | 'amount_mismatch' | 'order_status_unknown';
    }
  | { kind: 'divergent'; priority: 'critical' | 'high'; exposedCents: number };

export const SETTLED = new Set(['processing', 'completed']);
export const UNSETTLED = new Set(['pending', 'on-hold', 'failed']);

/**
 * Cancelado, mas ainda com a transação deste pagamento: a baixa aconteceu e a loja cancelou depois.
 */
export const cancelledAfterSettlement = (order: Order, paymentId: string) =>
  order.status === 'cancelled' && order.transactionId === paymentId;

/** Pagamento confirmado no PSP sem baixa no pedido da loja. */
export function evaluate(
  payment: Payment,
  order: Order | undefined,
  { now, toleranceMs }: { now: Date; toleranceMs: number },
): Verdict {
  const netCents = payment.amountCents - payment.refundedCents;
  if (payment.status !== 'approved' || netCents <= 0) {
    return { kind: 'ok', reason: 'payment_not_effective' };
  }
  if (!payment.orderExternalId) return { kind: 'inconclusive', reason: 'no_order_reference' };
  if (!order) return { kind: 'inconclusive', reason: 'order_not_found' };
  if (SETTLED.has(order.status)) return { kind: 'ok', reason: 'order_settled' };
  if (cancelledAfterSettlement(order, payment.externalId)) {
    return { kind: 'ok', reason: 'cancelled_after_settlement' };
  }

  const cancelled = order.status === 'cancelled';
  if (!cancelled && !UNSETTLED.has(order.status)) {
    return { kind: 'inconclusive', reason: 'order_status_unknown' };
  }
  if (order.currency !== payment.currency || order.totalCents !== payment.amountCents) {
    return { kind: 'inconclusive', reason: 'amount_mismatch' };
  }
  const approvedAt = payment.approvedAt ?? payment.updatedAt;
  if (now.getTime() - approvedAt.getTime() < toleranceMs) return { kind: 'waiting' };
  return {
    kind: 'divergent',
    priority: cancelled ? 'critical' : 'high',
    exposedCents: netCents,
  };
}
