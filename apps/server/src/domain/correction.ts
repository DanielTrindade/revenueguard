import { cancelledAfterSettlement, SETTLED, UNSETTLED } from './paid-without-settlement.ts';
import type { Order, Payment } from './types.ts';

export type CaseSnapshot = {
  paymentId: string;
  orderId: string;
  exposedCents: number;
  currency: string;
};

export type CorrectionCheck =
  | { kind: 'write' }
  | { kind: 'already_settled' }
  | {
      kind: 'refuse';
      reason:
        | 'payment_not_approved'
        | 'payment_refunded'
        | 'payment_order_mismatch'
        | 'amount_mismatch'
        | 'order_status_unknown'
        | 'cancelled_after_settlement'
        | 'cancelled_with_transaction';
    };

/** Decide, com o estado lido agora, se a baixa aprovada para o caso ainda se justifica. */
export function checkCorrection(
  item: CaseSnapshot,
  payment: Payment,
  order: Order,
): CorrectionCheck {
  const refuse = (reason: Extract<CorrectionCheck, { kind: 'refuse' }>['reason']) =>
    ({ kind: 'refuse', reason }) as const;

  if (payment.refundedCents > 0 || payment.status === 'refunded') return refuse('payment_refunded');
  if (payment.status !== 'approved') return refuse('payment_not_approved');
  if (payment.externalId !== item.paymentId || payment.orderExternalId !== item.orderId) {
    return refuse('payment_order_mismatch');
  }
  if (order.externalId !== item.orderId) return refuse('payment_order_mismatch');
  if (payment.currency !== item.currency || payment.amountCents !== item.exposedCents) {
    return refuse('amount_mismatch');
  }
  if (order.currency !== item.currency || order.totalCents !== item.exposedCents) {
    return refuse('amount_mismatch');
  }
  if (SETTLED.has(order.status)) return { kind: 'already_settled' };
  if (cancelledAfterSettlement(order, item.paymentId)) return refuse('cancelled_after_settlement');
  // Outra cobrança pode ter dado a baixa antes do cancelamento: reativar não é seguro.
  if (order.status === 'cancelled' && order.transactionId) {
    return refuse('cancelled_with_transaction');
  }
  if (order.status !== 'cancelled' && !UNSETTLED.has(order.status)) {
    return refuse('order_status_unknown');
  }
  return { kind: 'write' };
}
