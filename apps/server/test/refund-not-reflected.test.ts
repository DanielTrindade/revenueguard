import { expect, test } from 'vitest';
import { evaluateRefund } from '../src/domain/refund-not-reflected.ts';
import type { Order, Payment } from '../src/domain/types.ts';

// Dados simulados. Duplicata e ordem de entrega: refund.integration.test.ts.

const now = new Date('2026-12-29T12:00:00Z');
const context = { now, toleranceMs: 5 * 60_000, otherCharges: [] as Payment[] };
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

const payment = (changes: Partial<Payment> = {}): Payment => ({
  externalId: 'p1',
  status: 'refunded',
  orderExternalId: '1',
  currency: 'BRL',
  amountCents: 10_000,
  refundedCents: 10_000,
  method: 'pix',
  approvedAt: minutesAgo(90),
  updatedAt: minutesAgo(60),
  ...changes,
});
const partial = (refundedCents = 4_000) => payment({ status: 'approved', refundedCents });
const order = (changes: Partial<Order> = {}): Order => ({
  externalId: '1',
  status: 'processing',
  currency: 'BRL',
  totalCents: 10_000,
  refundedCents: 0,
  transactionId: 'p1',
  updatedAt: minutesAgo(80),
  ...changes,
});
const divergent = (exposedCents: number, refundedCents = exposedCents) => ({
  kind: 'divergent',
  priority: 'high',
  exposedCents,
  refundedCents,
});

test.each(['processing', 'completed'])('reembolso total com pedido em %s', (status) => {
  expect(evaluateRefund(payment(), order({ status }), context)).toEqual(divergent(10_000));
});

test('reembolso parcial expõe só o que a loja não registrou', () => {
  expect(evaluateRefund(partial(), order(), context)).toEqual(divergent(4_000));
  expect(evaluateRefund(partial(), order({ refundedCents: 1_500 }), context)).toEqual(
    divergent(2_500, 4_000),
  );
});

test.each([
  ['sem reembolso', partial(0), order(), 'no_refund'],
  [
    'contestação sem devolução',
    payment({ status: 'charged_back', refundedCents: 0 }),
    order(),
    'no_refund',
  ],
  ['pedido reembolsado', payment(), order({ status: 'refunded' }), 'refund_reflected'],
  [
    'reembolso registrado no pedido',
    partial(),
    order({ refundedCents: 4_000 }),
    'refund_reflected',
  ],
  ['pedido cancelado', payment(), order({ status: 'cancelled' }), 'order_cancelled'],
  ['pedido sem baixa', payment(), order({ status: 'pending' }), 'order_not_settled'],
])('sem problema: %s', (_name, paid, target, reason) => {
  expect(evaluateRefund(paid, target, context)).toEqual({ kind: 'ok', reason });
});

test.each([
  ['sem referência', payment({ orderExternalId: null }), order(), 'no_order_reference'],
  ['pedido não encontrado', payment(), undefined, 'order_not_found'],
  ['status desconhecido', payment(), order({ status: 'separando' }), 'order_status_unknown'],
  ['outra moeda', payment(), order({ currency: 'USD' }), 'amount_mismatch'],
  ['outro total', payment(), order({ totalCents: 20_000 }), 'amount_mismatch'],
  ['baixa de outra cobrança', payment(), order({ transactionId: 'p2' }), 'refund_other_charge'],
  ['baixa sem transação', payment(), order({ transactionId: '' }), 'refund_other_charge'],
  ['reembolsos não coletados', payment(), order({ refundedCents: null }), 'order_refunds_unknown'],
  ['em mediação', payment({ status: 'in_mediation' }), order(), 'refund_status_unclear'],
])('ambíguo: %s', (_name, paid, target, reason) => {
  expect(evaluateRefund(paid, target, context)).toEqual({ kind: 'inconclusive', reason });
});

test('dentro da tolerância, espera a loja registrar; no limite, aponta', () => {
  const at = (minutes: number) =>
    evaluateRefund(payment({ updatedAt: minutesAgo(minutes) }), order(), context);
  expect(at(4)).toEqual({ kind: 'waiting' });
  expect(at(5)).toEqual(divergent(10_000));
});

const other = (changes: Partial<Payment> = {}) =>
  payment({ externalId: 'p2', status: 'approved', refundedCents: 0, ...changes });
const withCharges = (target: Order, ...otherCharges: Payment[]) =>
  evaluateRefund(payment(), target, { ...context, otherCharges });

test('outra cobrança ainda paga torna a divergência ambígua', () => {
  const verdict = { kind: 'inconclusive', reason: 'other_charge_paid' };
  expect(withCharges(order(), other())).toEqual(verdict);
  expect(withCharges(order(), other({ refundedCents: 4_000 }))).toEqual(verdict);
  expect(withCharges(order(), other({ status: 'rejected' }))).toEqual(divergent(10_000));
});

test('o registrado no pedido é comparado com a soma devolvida nas cobranças', () => {
  const second = other({ status: 'refunded' });
  expect(withCharges(order({ refundedCents: 10_000 }), second)).toEqual({
    kind: 'inconclusive',
    reason: 'multiple_refunds',
  });
  expect(withCharges(order({ refundedCents: 20_000 }), second)).toEqual({
    kind: 'ok',
    reason: 'refund_reflected',
  });
});

test('status reembolsado sem valor informado usa o total da cobrança', () => {
  expect(evaluateRefund(payment({ refundedCents: 0 }), order(), context)).toEqual(
    divergent(10_000),
  );
});
