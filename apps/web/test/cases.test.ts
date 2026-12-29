import { describe, expect, test } from 'vitest';
import { loadCases, panelState } from '../src/lib/cases';
import { exceptionCase, response } from './fixtures';

const answering = (body: unknown, status = 200) =>
  loadCases('http://api', async () => new Response(JSON.stringify(body), { status }));

const stateOf = async (body: unknown, status?: number) => panelState(await answering(body, status));

test('consulta /cases sem cache e preserva a ordem da API', async () => {
  const cases = [{ ...exceptionCase(), id: 2, priority: 'critical' as const }, exceptionCase()];
  let request: [unknown, RequestInit | undefined] | undefined;
  const result = await loadCases('http://api', async (url, init) => {
    request = [url, init];
    return Response.json(response({ cases }));
  });
  expect(request?.[0]).toBe('http://api/cases');
  expect(request?.[1]?.cache).toBe('no-store');
  expect(result.ok && result.data.cases.map((item) => item.id)).toEqual([2, 1]);
});

describe('escolha do estado', () => {
  test('com casos', async () => {
    expect(await stateOf(response())).toBe('cases');
  });

  test('sem casos depois de uma verificação', async () => {
    expect(await stateOf(response({ cases: [] }))).toBe('no_cases');
  });

  test('nenhuma verificação feita', async () => {
    expect(await stateOf(response({ cases: [], lastRun: null }))).toBe('never_checked');
  });

  test.each([404, 500])('resposta HTTP %i não vira fila vazia', async (status) => {
    expect(await stateOf(response({ cases: [] }), status)).toBe('unavailable');
  });

  test('API fora do ar', async () => {
    const result = await loadCases('http://api', async () => {
      throw new TypeError('fetch failed');
    });
    expect(panelState(result)).toBe('unavailable');
  });

  test('corpo que não é JSON', async () => {
    const result = await loadCases('http://api', async () => new Response('<html>'));
    expect(panelState(result)).toBe('unavailable');
  });

  test.each([
    ['nulo', null],
    ['vazio', {}],
    ['sem lastRun', { cases: [], underInvestigation: [] }],
    ['dinheiro fracionado', response({ cases: [{ ...exceptionCase(), exposedCents: 10.5 }] })],
    ['moeda inválida', response({ underInvestigation: [{ currency: 'R$', cents: 1 }] })],
    ['data inválida', response({ cases: [{ ...exceptionCase(), occurredAt: 'ontem' }] })],
  ])('formato inesperado (%s)', async (_, body) => {
    expect(await stateOf(body)).toBe('unavailable');
  });
});
