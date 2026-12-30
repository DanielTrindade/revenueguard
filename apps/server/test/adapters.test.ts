import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { getJson } from '../src/adapters/http.ts';
import { orderIdFrom } from '../src/adapters/mercado-pago.ts';
import { fetchOrder } from '../src/adapters/woocommerce.ts';

afterEach(() => vi.unstubAllGlobals());

const url = new URL('http://loja.test/orders?chave=valor');
const respondWith = (...responses: (Response | Error)[]) => {
  const fetch = vi.fn(async () => {
    const next = responses.shift();
    if (!next || next instanceof Error) throw next ?? new Error('sem resposta');
    return next;
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

test.each([429, 500, 503])('tenta de novo após HTTP %i', async (status) => {
  const fetch = respondWith(new Response('', { status }), Response.json({ ok: true }));
  expect(await getJson(url, 'x', { baseDelayMs: 1 })).toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each([400, 401, 403])('não insiste em HTTP %i', async (status) => {
  const fetch = respondWith(new Response('', { status }));
  await expect(getJson(url, 'segredo', { baseDelayMs: 1 })).rejects.toThrow(`HTTP ${status}`);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('desiste após o limite, sem expor a query no erro', async () => {
  const fetch = respondWith();
  const error = await getJson(url, 'segredo', { baseDelayMs: 1 }).catch((e: Error) => e);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(String(error)).toContain('http://loja.test/orders');
  expect(String(error)).not.toMatch(/valor|segredo/);
});

// Servidores de verdade: a recusa depende de como o `fetch` do Node relata o redirecionamento.
test.each([301, 302, 307])('não segue nem repete um redirecionamento %i', async (status) => {
  const received: string[] = [];
  const server = Fastify();
  server.addHook('onRequest', async (request) => {
    received.push(request.url);
  });
  server.get('/orders', async (_request, reply) => reply.redirect('/destino', status));
  server.get('/destino', async () => ({}));
  await server.listen({ port: 0, host: '127.0.0.1' });
  const origin = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
  try {
    await expect(
      getJson(new URL('/orders?chave=valor', origin), 'segredo', { baseDelayMs: 1 }),
    ).rejects.toThrow(`${origin}/orders: redirecionamento recusado`);
    expect(received).toEqual(['/orders?chave=valor']);
  } finally {
    await server.close();
  }
});

test.each([
  ['WC-1017', '1017'],
  ['LOJA-1017', null],
  ['WC-', null],
  ['WC-10a', null],
  [null, null],
])('referência %s aponta para o pedido %s', (reference, expected) => {
  expect(orderIdFrom(reference, 'WC-')).toBe(expected);
});

test('o pedido normalizado mantém a ordem das chaves, que entra no hash do ledger', async () => {
  respondWith(
    Response.json({
      id: 1018,
      status: 'processing',
      currency: 'BRL',
      total: '389.90',
      date_modified_gmt: '2026-12-29T12:00:00',
      transaction_id: '900018',
    }),
  );
  const config = { url: 'http://loja.test', consumerKey: 'ck', consumerSecret: 'cs' };
  expect(JSON.stringify(await fetchOrder(config, '1018'))).toBe(
    '{"externalId":"1018","status":"processing","currency":"BRL","totalCents":38990,' +
      '"updatedAt":"2026-12-29T12:00:00.000Z","transactionId":"900018"}',
  );
});
