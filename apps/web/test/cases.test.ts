import { describe, expect, test } from 'vitest';
import {
  isRunStale,
  loadCases,
  panelState,
  STALE_RUN_MS,
  staleEvidenceReason,
} from '../src/lib/cases';
import { exceptionCase, response } from './fixtures';

const answering = (body: unknown, status = 200) =>
  loadCases('http://api', async () => new Response(JSON.stringify(body), { status }));

// Um minuto depois da verificação das fixtures.
const now = new Date('2026-12-29T12:01:00.000Z');
const stateOf = async (body: unknown, status?: number) =>
  panelState(await answering(body, status), now);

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
    expect(panelState(result, now)).toBe('unavailable');
  });

  test('corpo que não é JSON', async () => {
    const result = await loadCases('http://api', async () => new Response('<html>'));
    expect(panelState(result, now)).toBe('unavailable');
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

describe('verificação atrasada', () => {
  const finishedAt = '2026-12-29T12:00:00.000Z';
  const after = (ms: number) => new Date(Date.parse(finishedAt) + ms);

  test('só passa a ser atrasada depois de 15 minutos', () => {
    expect(STALE_RUN_MS).toBe(15 * 60_000);
    expect(isRunStale(finishedAt, after(STALE_RUN_MS - 1))).toBe(false);
    expect(isRunStale(finishedAt, after(STALE_RUN_MS))).toBe(false);
    expect(isRunStale(finishedAt, after(STALE_RUN_MS + 1))).toBe(true);
  });

  test('fila vazia atrasada não se apresenta como em dia; com casos, eles continuam', async () => {
    const late = after(STALE_RUN_MS + 1);
    expect(panelState(await answering(response({ cases: [] })), late)).toBe('no_cases_stale');
    expect(panelState(await answering(response()), late)).toBe('cases');
  });
});

describe('evidência desatualizada', () => {
  const run = (paymentId: string) => ({
    finishedAt: '2026-12-29T12:00:00.000Z',
    inconclusive: [{ paymentId, reason: 'order_status_unknown' }],
  });

  test('marca o caso cujo pagamento ficou inconclusivo', () => {
    const item = exceptionCase();
    expect(staleEvidenceReason(item, run(item.paymentId))).toBe('order_status_unknown');
  });

  test('não marca os demais casos', () => {
    expect(staleEvidenceReason(exceptionCase(), run('900500'))).toBeUndefined();
    expect(staleEvidenceReason(exceptionCase(), null)).toBeUndefined();
  });
});
