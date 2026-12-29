import { expect, test } from 'vitest';
import { createDataset } from './dataset.ts';

test('reproduz os números do exemplo do brief', () => {
  const { orders, payments, expected } = createDataset(new Date('2026-12-29T12:00:00Z'));
  const approved = payments.filter((p) => p.status === 'approved' && p.external_reference);
  const settled = orders.filter((o) => ['processing', 'completed'].includes(o.status));
  expect(orders).toHaveLength(100);
  expect(approved).toHaveLength(85);
  expect(settled).toHaveLength(82);
  expect(expected.reduce((sum, item) => sum + item.amountCents, 0)).toBe(120_000);
});
