import { expect, test } from 'vitest';
import { evaluate } from '../src/domain/paid-without-settlement.ts';
import type { Order, Payment } from '../src/domain/types.ts';

const now = new Date('2026-12-29T12:00:00Z');
const context = { now, toleranceMs: 5 * 60_000 };
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

const payment = (changes: Partial<Payment> = {}): Payment => ({
  externalId: 'p1',
  status: 'approved',
  orderExternalId: '1',
  currency: 'BRL',
  amountCents: 10_000,
  refundedCents: 0,
  method: 'pix',
  approvedAt: minutesAgo(60),
  updatedAt: minutesAgo(60),
  ...changes,
});
const order = (changes: Partial<Order> = {}): Order => ({
  externalId: '1',
  status: 'pending',
  currency: 'BRL',
  totalCents: 10_000,
  refundedCents: 0,
  transactionId: '',
  updatedAt: minutesAgo(61),
  ...changes,
});

test.each(['pending', 'on-hold', 'failed'])('pago com pedido em %s é divergência', (status) => {
  expect(evaluate(payment(), order({ status }), context)).toEqual({
    kind: 'divergent',
    priority: 'high',
    exposedCents: 10_000,
  });
});

test('pago com pedido cancelado tem prioridade máxima', () => {
  expect(evaluate(payment(), order({ status: 'cancelled' }), context)).toMatchObject({
    kind: 'divergent',
    priority: 'critical',
  });
});

test('reembolso parcial reduz o valor exposto', () => {
  expect(evaluate(payment({ refundedCents: 4_000 }), order(), context)).toMatchObject({
    exposedCents: 6_000,
  });
});

test.each(['processing', 'completed'])('pedido em %s já teve baixa', (status) => {
  expect(evaluate(payment(), order({ status }), context)).toEqual({
    kind: 'ok',
    reason: 'order_settled',
  });
});

test.each(['pending', 'rejected', 'cancelled', 'refunded', 'charged_back', 'in_mediation'])(
  'pagamento %s não gera divergência',
  (status) => {
    expect(evaluate(payment({ status }), order(), context)).toMatchObject({ kind: 'ok' });
  },
);

test('pagamento totalmente reembolsado não gera divergência', () => {
  expect(evaluate(payment({ refundedCents: 10_000 }), order(), context)).toMatchObject({
    kind: 'ok',
  });
});

test('aguarda a tolerância antes de alertar e alerta exatamente no limite', () => {
  const recent = payment({ approvedAt: minutesAgo(4) });
  const limit = payment({ approvedAt: minutesAgo(5) });
  expect(evaluate(recent, order(), context)).toEqual({ kind: 'waiting' });
  expect(evaluate(limit, order(), context)).toMatchObject({ kind: 'divergent' });
});

test.each([
  ['no_order_reference', payment({ orderExternalId: null }), undefined],
  ['order_not_found', payment(), undefined],
  ['amount_mismatch', payment({ amountCents: 9_000 }), order()],
  ['amount_mismatch', payment({ currency: 'USD' }), order()],
  ['order_status_unknown', payment(), order({ status: 'trash' })],
] as const)('sem evidência suficiente se abstém: %s', (reason, paid, target) => {
  expect(evaluate(paid, target, context)).toEqual({ kind: 'inconclusive', reason });
});

const cancelledWith = (transactionId: string) => order({ status: 'cancelled', transactionId });

test('cancelado depois da baixa deste pagamento não é divergência', () => {
  const verdict = { kind: 'ok', reason: 'cancelled_after_settlement' };
  expect(evaluate(payment(), cancelledWith('p1'), context)).toEqual(verdict);
  // A baixa já aconteceu: nem a tolerância nem uma mudança no total trazem o alerta de volta.
  expect(evaluate(payment({ approvedAt: minutesAgo(1) }), cancelledWith('p1'), context)).toEqual(
    verdict,
  );
  expect(evaluate(payment(), { ...cancelledWith('p1'), totalCents: 1 }, context)).toEqual(verdict);
});

test('cancelado com a transação de outra cobrança segue como divergência deste pagamento', () => {
  expect(evaluate(payment(), cancelledWith('p2'), context)).toMatchObject({
    kind: 'divergent',
    priority: 'critical',
  });
});

test.each(['pending', 'on-hold', 'failed'])(
  'em %s, a transação gravada não prova a baixa',
  (status) => {
    expect(evaluate(payment(), order({ status, transactionId: 'p1' }), context)).toMatchObject({
      kind: 'divergent',
    });
  },
);
