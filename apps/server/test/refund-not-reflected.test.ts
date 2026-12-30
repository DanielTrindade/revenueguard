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
  otherPaid: [] as { id: string; cents: number }[],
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

// Pedido de 100, com a baixa em p1: devolvido em p1 e p2, registrado, e o que se espera de p1.
const charges = (first: number, second: number) => ({
  paid: payment({ status: first === 10_000 ? 'refunded' : 'approved', refundedCents: first }),
  others: [other({ status: second === 10_000 ? 'refunded' : 'approved', refundedCents: second })],
});
const evaluatePair = (first: number, second: number, registered: number) => {
  const { paid, others } = charges(first, second);
  return evaluateRefund(paid, order({ refundedCents: registered }), {
    ...context,
    otherCharges: others,
  });
};

test.each([
  [10_000, 10_000, 0, 10_000, []],
  [4_000, 10_000, 0, 4_000, []],
  [10_000, 4_000, 0, 4_000, [{ id: 'p2', cents: 6_000 }]],
])(
  'p1 %i e p2 %i devolvidos, %i registrado: caso de %i',
  (first, second, registered, exposed, otherPaid) => {
    expect(evaluatePair(first, second, registered)).toEqual({
      ...divergent(exposed, first),
      otherPaid,
    });
  },
);

test('o registrado que cobre a cobrança da baixa a encerra', () => {
  expect(evaluatePair(4_000, 10_000, 4_000)).toEqual({ kind: 'ok', reason: 'refund_reflected' });
});

test('saldo de outra cobrança que cobre o devolvido deixa ambíguo', () => {
  const verdict = { kind: 'inconclusive', reason: 'other_charge_paid' };
  expect(withCharges(order(), other())).toEqual(verdict);
  expect(evaluatePair(4_000, 4_000, 0)).toEqual(verdict);
  expect(withCharges(order(), other({ status: 'rejected' }))).toEqual(divergent(10_000));
});

test('a cobrança que não deu a baixa não vira caso', () => {
  expect(withCharges(order({ transactionId: 'p2' }), other())).toEqual({
    kind: 'inconclusive',
    reason: 'refund_other_charge',
  });
});

test('pedido dividido em duas cobranças não passa por refletido', () => {
  const split = payment({ amountCents: 6_000, refundedCents: 6_000 });
  const rest = other({ amountCents: 4_000 });
  for (const refundedCents of [0, 6_000]) {
    expect(
      evaluateRefund(split, order({ refundedCents }), { ...context, otherCharges: [rest] }),
    ).toEqual({ kind: 'inconclusive', reason: 'amount_mismatch' });
  }
});

test('outra moeda com saldo não se desconta', () => {
  expect(withCharges(order(), other({ currency: 'USD' }))).toEqual({
    kind: 'inconclusive',
    reason: 'amount_mismatch',
  });
});

test('a tolerância conta do reembolso mais recente entre as cobranças', () => {
  const recent = other({ status: 'refunded', updatedAt: minutesAgo(1) });
  expect(withCharges(order(), recent)).toEqual({ kind: 'waiting' });
});

test('status reembolsado sem valor informado usa o total da cobrança', () => {
  expect(evaluateRefund(payment({ refundedCents: 0 }), order(), context)).toEqual(
    divergent(10_000),
  );
});
