import { describe, expect, test } from 'vitest';
import {
  type CasesResult,
  type ExceptionCase,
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

// Responde a cada uma das duas leituras com os casos do status pedido.
const byStatus =
  (open: ExceptionCase[], investigating: ExceptionCase[]): typeof fetch =>
  async (url) =>
    Response.json(
      response({ cases: String(url).includes('status=investigating') ? investigating : open }),
    );

const item = (id: number, overrides: Partial<ExceptionCase> = {}): ExceptionCase => ({
  ...exceptionCase(),
  id,
  ...overrides,
});

const idsOf = (result: CasesResult) => result.ok && result.data.cases.map(({ id }) => id);

test('lê abertos e em investigação sem cache', async () => {
  const requests: [string, RequestCache | undefined][] = [];
  await loadCases('http://api', async (url, init) => {
    requests.push([String(url), init?.cache]);
    return Response.json(response());
  });
  expect(requests).toEqual([
    ['http://api/cases', 'no-store'],
    ['http://api/cases?status=investigating', 'no-store'],
  ]);
});

test('intercala as duas listas na ordem da API: crítico, valor e id', async () => {
  const open = [item(3, { exposedCents: 900 }), item(5, { exposedCents: 100 })];
  const investigating = [
    item(4, { status: 'investigating', priority: 'critical', exposedCents: 50 }),
    item(2, { status: 'investigating', exposedCents: 900 }),
    item(1, { status: 'investigating', exposedCents: 500 }),
  ];
  expect(idsOf(await loadCases('http://api', byStatus(open, investigating)))).toEqual([
    4, 2, 3, 1, 5,
  ]);
});

test('não compara centavos de moedas diferentes: críticos, depois moeda e valor', async () => {
  const open = [
    item(1, { currency: 'USD', exposedCents: 900 }),
    item(2, { currency: 'BRL', exposedCents: 100 }),
    item(3, { currency: 'USD', exposedCents: 50, priority: 'critical' }),
  ];
  const investigating = [
    item(4, { status: 'investigating', currency: 'BRL', exposedCents: 500 }),
    item(5, { status: 'investigating', currency: 'BRL', exposedCents: 10, priority: 'critical' }),
  ];
  expect(idsOf(await loadCases('http://api', byStatus(open, investigating)))).toEqual([
    5, 3, 4, 2, 1,
  ]);
});

test('só casos em investigação não é fila vazia', async () => {
  const only = [item(1, { status: 'investigating' })];
  expect(panelState(await loadCases('http://api', byStatus([], only)), now)).toBe('cases');
});

test('caso que vem nas duas leituras aparece uma vez', async () => {
  const fetcher = byStatus([item(1)], [item(1, { status: 'investigating' })]);
  expect(idsOf(await loadCases('http://api', fetcher))).toEqual([1]);
});

test.each([
  ['abertos', false],
  ['em investigação', true],
])('falha ao ler os casos %s é erro, nunca lista parcial', async (_, failInvestigating) => {
  const result = await loadCases('http://api', async (url) =>
    String(url).includes('status=investigating') === failInvestigating
      ? new Response(null, { status: 500 })
      : Response.json(response()),
  );
  expect(result).toEqual({ ok: false, error: 'A API respondeu HTTP 500.', answered: true });
});

test.each([
  ['timeout', new DOMException('timeout', 'TimeoutError')],
  ['conexão interrompida', new TypeError('terminated')],
])('%s no meio do corpo é falta de conexão, não formato', async (_, error) => {
  const result = await loadCases('http://api', async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"cases":['));
      },
      pull(controller) {
        controller.error(error);
      },
    });
    return new Response(body);
  });
  expect(result).toEqual({ ok: false, error: 'Sem conexão com a API.', answered: false });
});

test('JSON inválido lido por inteiro é erro de formato', async () => {
  const result = await loadCases('http://api', async () => new Response('{"cases":['));
  expect(result).toEqual({
    ok: false,
    error: 'A API respondeu em um formato inesperado.',
    answered: true,
  });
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
