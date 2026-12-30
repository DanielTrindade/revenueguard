import { expect, test } from 'vitest';
import { createDataset, decimal } from './dataset.ts';

test('reproduz os números do exemplo do brief', () => {
  const { orders, payments, expected } = createDataset(new Date('2026-12-29T12:00:00Z'));
  const approved = payments.filter((p) => p.status === 'approved' && p.external_reference);
  const settled = orders.filter((o) => ['processing', 'completed'].includes(o.status));
  expect(orders).toHaveLength(100);
  expect(approved).toHaveLength(85);
  expect(settled).toHaveLength(82);
  expect(expected.reduce((sum, item) => sum + item.amountCents, 0)).toBe(120_000);
});

test.each([
  [5, '0.05'],
  [2_005, '20.05'],
  // Dividir por 100 em ponto flutuante devolveria "90071992547409.84".
  [9_007_199_254_740_985, '90071992547409.85'],
])('formata %i centavos como %s', (cents, text) => {
  expect(decimal(cents)).toBe(text);
});
