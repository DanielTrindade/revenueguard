import { expect, test } from 'vitest';
import { buildSimulator } from './app.ts';
import { createDataset } from './dataset.ts';

const basic = (key: string, secret: string) =>
  `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;

test.each([
  ['sem credencial', {}],
  ['credencial errada', { authorization: basic('ck', 'errado') }],
  ['token do PSP', { authorization: 'Bearer token' }],
])('a escrita recusa %s e não altera o pedido', async (_, headers) => {
  const dataset = createDataset();
  const app = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  const order = dataset.orders.find((candidate) => candidate.status === 'pending');
  const before = structuredClone(order);
  const response = await app.inject({
    method: 'PUT',
    url: `/wp-json/wc/v3/orders/${order?.id}`,
    headers: headers as Record<string, string>,
    payload: { set_paid: true, transaction_id: '1' },
  });
  expect(response.statusCode).toBe(401);
  expect(order).toEqual(before);
  await app.close();
});

test.each([
  ['', 'processing', '2'],
  ['1', 'cancelled', '1'],
])(
  'set_paid em pedido cancelado com transação "%s" termina em %s',
  async (transaction, status, kept) => {
    const dataset = createDataset();
    const app = buildSimulator({
      dataset,
      consumerKey: 'ck',
      consumerSecret: 'cs',
      accessToken: 'token',
    });
    const order = dataset.orders.find((candidate) => candidate.status === 'cancelled');
    if (!order) throw new Error('sem pedido cancelado');
    order.transaction_id = transaction;
    const response = await app.inject({
      method: 'PUT',
      url: `/wp-json/wc/v3/orders/${order.id}`,
      headers: { authorization: basic('ck', 'cs') },
      payload: { set_paid: true, transaction_id: '2' },
    });
    expect(response.statusCode).toBe(200);
    expect(order).toMatchObject({ status, transaction_id: kept });
    await app.close();
  },
);
