import { afterEach, expect, test, vi } from 'vitest';
import { getJson } from '../src/adapters/http.ts';
import { orderIdFrom } from '../src/adapters/mercado-pago.ts';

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

test.each([
  ['WC-1017', '1017'],
  ['LOJA-1017', null],
  ['WC-', null],
  ['WC-10a', null],
  [null, null],
])('referência %s aponta para o pedido %s', (reference, expected) => {
  expect(orderIdFrom(reference, 'WC-')).toBe(expected);
});
