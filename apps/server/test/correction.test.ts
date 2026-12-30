import { expect, test } from 'vitest';
import { checkCorrection } from '../src/domain/correction.ts';
import type { Order, Payment } from '../src/domain/types.ts';

const at = new Date('2026-12-29T12:00:00Z');
const item = { paymentId: '1', orderId: '10', exposedCents: 5000, currency: 'BRL' };
const payment: Payment = {
  externalId: '1',
  status: 'approved',
  orderExternalId: '10',
  currency: 'BRL',
  amountCents: 5000,
  refundedCents: 0,
  method: 'pix',
  approvedAt: at,
  updatedAt: at,
};
const order: Order = {
  externalId: '10',
  status: 'pending',
  currency: 'BRL',
  totalCents: 5000,
  refundedCents: 0,
  transactionId: '',
  updatedAt: at,
};

test.each(['pending', 'on-hold', 'failed', 'cancelled'])('escreve em pedido %s', (status) => {
  expect(checkCorrection(item, payment, { ...order, status })).toEqual({ kind: 'write' });
});

test.each(['processing', 'completed'])('não escreve em pedido %s', (status) => {
  expect(checkCorrection(item, payment, { ...order, status })).toEqual({
    kind: 'already_settled',
  });
});

test.each([
  ['reembolso parcial', { refundedCents: 1 }, {}, 'payment_refunded'],
  ['reembolso total', { status: 'refunded' }, {}, 'payment_refunded'],
  ['chargeback', { status: 'charged_back' }, {}, 'payment_not_approved'],
  ['outra referência', { orderExternalId: '11' }, {}, 'payment_order_mismatch'],
  ['outro valor no PSP', { amountCents: 4999 }, {}, 'amount_mismatch'],
  ['outra moeda no PSP', { currency: 'USD' }, {}, 'amount_mismatch'],
  ['outro total na loja', {}, { totalCents: 5001 }, 'amount_mismatch'],
  ['outra moeda na loja', {}, { currency: 'USD' }, 'amount_mismatch'],
  ['status desconhecido', {}, { status: 'refunded' }, 'order_status_unknown'],
])('recusa: %s', (_, paymentChange, orderChange, reason) => {
  expect(
    checkCorrection(item, { ...payment, ...paymentChange }, { ...order, ...orderChange }),
  ).toEqual({ kind: 'refuse', reason });
});

test.each([
  ['1', 'cancelled_after_settlement'],
  ['2', 'cancelled_with_transaction'],
])('não reativa o pedido cancelado que registra a transação %s', (transactionId, reason) => {
  expect(checkCorrection(item, payment, { ...order, status: 'cancelled', transactionId })).toEqual({
    kind: 'refuse',
    reason,
  });
});
