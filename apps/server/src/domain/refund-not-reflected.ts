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
        | 'other_charge_paid'
        | 'multiple_refunds'
        | 'order_refunds_unknown';
    }
  /** `refundedCents` é o valor devolvido que a regra usou nesta cobrança. */
  | { kind: 'divergent'; priority: 'high'; exposedCents: number; refundedCents: number };

/** O devolvido ao comprador; o status `refunded` vale pelo total da cobrança. */
const refundedOf = ({ status, amountCents, refundedCents }: Payment) =>
  status === 'refunded' ? amountCents : Math.min(refundedCents, amountCents);

/**
 * Pagamento reembolsado no PSP e a loja ainda conta a venda como paga. A loja mostra o reembolso
 * pelo status `refunded` ou pelos reembolsos registrados no pedido. Pedido cancelado ou sem baixa
 * não conta como venda paga, então não há o que apontar.
 */
export function evaluateRefund(
  payment: Payment,
  order: Order | undefined,
  {
    now,
    toleranceMs,
    otherCharges,
  }: {
    now: Date;
    toleranceMs: number;
    /** As demais cobranças que referenciam o mesmo pedido. */
    otherCharges: Payment[];
  },
): RefundVerdict {
  const refundedCents = refundedOf(payment);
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
  const otherRefunds = otherCharges.filter((other) => refundedOf(other) > 0);
  // Moedas diferentes não se somam.
  if ([order, ...otherRefunds].some(({ currency }) => currency !== payment.currency)) {
    return { kind: 'inconclusive', reason: 'amount_mismatch' };
  }
  // O pedido soma os reembolsos sem dizer de qual cobrança é cada um: compara com o total deles.
  const otherCents = otherRefunds.reduce((sum, other) => sum + refundedOf(other), 0);
  if (order.refundedCents !== null && order.refundedCents >= refundedCents + otherCents) {
    return { kind: 'ok', reason: 'refund_reflected' };
  }
  // Com outra cobrança ainda paga, a venda pode seguir paga mesmo sem o registro.
  const stillPaid = otherCharges.some(
    (other) => other.status === 'approved' && other.amountCents > refundedOf(other),
  );
  if (stillPaid) return { kind: 'inconclusive', reason: 'other_charge_paid' };
  if (otherCents > 0) return { kind: 'inconclusive', reason: 'multiple_refunds' };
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
  const exposedCents = refundedCents - order.refundedCents;
  return { kind: 'divergent', priority: 'high', exposedCents, refundedCents };
}
