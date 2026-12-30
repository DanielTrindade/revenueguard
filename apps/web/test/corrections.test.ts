import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import {
  attemptKey,
  attemptState,
  attribution,
  parseInput,
  propose,
  readAfterCollection,
  sendCorrection,
  visibleOutcome,
} from '../src/lib/corrections';
import { CORRECTION_REASON } from '../src/lib/labels';
import { attempt, exceptionCase } from './fixtures';

const lastRun = { finishedAt: '2026-12-29T12:00:00.000Z', inconclusive: [] };
const proposalFor = (
  item = exceptionCase(),
  { staleReason, cases = [item] }: { staleReason?: string; cases?: (typeof item)[] } = {},
) => propose(item, { staleReason, lastRun, cases });

describe('chave de idempotência', () => {
  test('sem tentativas, é a mesma a cada desenho da tela', () => {
    expect(attemptKey(1, [])).toBe('painel-1-0');
    expect(attemptKey(2, [])).toBe('painel-2-0');
  });

  test.each(['pending', 'uncertain'] as const)(
    'tentativa %s reaproveita a chave dela',
    (status) => {
      const open = attempt({ status, idempotencyKey: 'correcao-por-curl', finishedAt: null });
      expect(attemptKey(1, [open])).toBe('correcao-por-curl');
    },
  );

  test.each(['refused', 'failed'] as const)('depois de %s, usa outra', (status) => {
    expect(attemptKey(1, [attempt({ id: 7, status })])).toBe('painel-1-7');
    expect(attemptKey(1, [attempt({ id: 7, status }), attempt({ id: 9, status })])).toBe(
      'painel-1-9',
    );
  });

  test.each(['correction_in_progress', 'idempotency_key_reused'])(
    'recusa %s não consome a chave',
    (reason) => {
      const refused = attempt({ id: 8, status: 'refused', reason });
      expect(attemptKey(1, [refused])).toBe('painel-1-0');
      expect(attemptKey(1, [attempt({ id: 7, status: 'failed' }), refused])).toBe('painel-1-7');
    },
  );
});

describe('ação proposta', () => {
  const withAttempts = (...corrections: ReturnType<typeof attempt>[]) => ({
    ...exceptionCase(),
    corrections,
  });
  const blocked = (reason: string) => ({ kind: 'blocked', reason });

  test('oferece a baixa sem tentativa, ou depois de recusa ou falha', () => {
    expect(proposalFor()).toEqual({ kind: 'offer' });
    for (const status of ['refused', 'failed'] as const) {
      expect(proposalFor(withAttempts(attempt({ status })))).toEqual({ kind: 'offer' });
    }
  });

  test.each(['pending', 'uncertain'] as const)('%s só permite consultar', (status) => {
    const open = attempt({ status });
    const item = { ...withAttempts(open), refundedCents: 100 };
    expect(proposalFor(item, { staleReason: 'order_not_found' })).toEqual({
      kind: 'consult',
      attempt: open,
    });
  });

  const cancelled = (orderTransactionId: string) => {
    const base = exceptionCase();
    const order = { ...base.evidence.order, status: 'cancelled' };
    return { ...base, orderTransactionId, evidence: { ...base.evidence, order } };
  };

  test('não oferece reativar o pedido cancelado que registra outra cobrança', () => {
    expect(proposalFor(cancelled('900600'))).toEqual(blocked('cancelled_with_transaction'));
  });

  test('segue oferecendo no cancelado sem transação', () => {
    expect(proposalFor(cancelled(''))).toEqual({ kind: 'offer' });
  });

  test('explica por que não pode corrigir', () => {
    expect(proposalFor(exceptionCase(), { staleReason: 'order_not_found' })).toEqual(
      blocked('stale_evidence'),
    );
    expect(proposalFor({ ...exceptionCase(), refundedCents: 1 })).toEqual(
      blocked('partial_refund'),
    );
    expect(proposalFor(withAttempts(attempt()))).toEqual(blocked('applied_waiting'));
    expect(proposalFor({ ...exceptionCase(), rule: 'outra' })).toEqual(blocked('unknown_rule'));
    expect(proposalFor({ ...exceptionCase(), rule: 'refund_not_reflected' })).toEqual(
      blocked('refund_rule'),
    );
    expect(
      proposalFor(
        { ...exceptionCase(), rule: 'refund_not_reflected' },
        { staleReason: 'refund_status_unclear' },
      ),
    ).toEqual(blocked('stale_evidence'));
  });

  test('pedido que já tinha baixa espera a coleta seguinte', () => {
    const settled = (finishedAt: string) =>
      withAttempts(attempt({ status: 'already_settled', finishedAt }));
    expect(proposalFor(settled('2026-12-29T12:00:30.000Z'))).toEqual(blocked('settled_waiting'));
    expect(proposalFor(settled('2026-12-29T11:59:00.000Z'))).toEqual({ kind: 'offer' });
  });

  test('não escreve com outro caso do pedido sem resultado', () => {
    const item = exceptionCase();
    const sibling = { ...withAttempts(attempt({ status: 'uncertain' })), id: 2 };
    expect(proposalFor(item, { cases: [item, sibling] })).toEqual(blocked('order_has_unfinished'));
  });
});

describe('estados e motivos', () => {
  const open = { status: 'open', reconciledCents: null } as const;
  const confirmed = { status: 'resolved', reconciledCents: 100 } as const;
  const unconfirmed = { status: 'resolved', reconciledCents: null } as const;

  test.each([
    ['pending', null, open, 'in_progress'],
    ['refused', 'correction_in_progress', open, 'refused'],
    ['uncertain', 'write_unconfirmed', open, 'uncertain'],
    ['applied', null, open, 'applied_waiting'],
    ['applied', null, confirmed, 'confirmed'],
    ['applied', null, unconfirmed, 'applied_unconfirmed'],
    ['already_settled', null, unconfirmed, 'already_settled'],
    ['refused', 'payment_refunded', open, 'refused'],
    ['failed', 'not_applied', open, 'failed'],
  ] as const)('%s (%s) vira %s', (status, _, item, state) => {
    expect(attemptState({ status }, item)).toBe(state);
  });

  test('só atribui à correção o que o servidor confirmou', () => {
    const item = { ...exceptionCase(), status: 'resolved', resolution: 'order_settled' } as const;
    const applied = { ...item, corrections: [attempt()] };
    expect(attribution({ ...applied, reconciledCents: 100 })).toBe('reconciled');
    expect(attribution(applied)).toBe('unconfirmed');
    for (const status of ['already_settled', 'uncertain', 'failed'] as const) {
      expect(attribution({ ...item, corrections: [attempt({ status })] })).toBe(
        'settled_otherwise',
      );
    }
    for (const resolution of ['payment_not_effective', 'cancelled_after_settlement'] as const) {
      expect(attribution({ ...applied, resolution })).toBe(resolution);
    }
  });

  test('caso de reembolso encerrado não é tratado como encerrado sem baixa', () => {
    const item = { ...exceptionCase(), rule: 'refund_not_reflected', status: 'resolved' } as const;
    expect(attribution({ ...item, resolution: 'refund_reflected' })).toBe('refund_closed');
  });

  test('aviso de dúvida some quando outra tentativa passa a ser a atual', () => {
    const input = { caseId: 1, key: 'painel-1-0', approvedBy: 'Ana' };
    const open = [
      { kind: 'no_response' },
      { kind: 'recorded', status: 'uncertain', reason: 'write_unconfirmed' },
    ] as const;
    for (const outcome of open) {
      expect(visibleOutcome({ input, outcome }, 'painel-1-0')).toEqual(outcome);
      expect(visibleOutcome({ input, outcome }, 'painel-1-7')).toBeUndefined();
    }
    const refused = { kind: 'recorded', status: 'refused', reason: 'amount_mismatch' } as const;
    expect(visibleOutcome({ input, outcome: refused }, 'painel-1-7')).toEqual(refused);
  });

  test('avisa quando uma tentativa leu o pedido depois da coleta da evidência', () => {
    const item = { ...exceptionCase(), corrections: [attempt()] };
    expect(readAfterCollection(item, lastRun)).toMatchObject({ status: 'processing' });
    const later = { finishedAt: '2026-12-29T12:05:00.000Z', inconclusive: [] };
    expect(readAfterCollection(item, later)).toBeUndefined();
  });

  // O servidor é a fonte dos motivos: um código novo sem tradução quebra aqui.
  test('todo motivo gravado pelo servidor tem texto em português', async () => {
    const { readFile } = await import('node:fs/promises');
    const read = (path: string) =>
      readFile(new URL(`../../server/src/${path}`, import.meta.url), 'utf8');
    const source = (await read('corrections.ts')) + (await read('domain/correction.ts'));
    const reasons = [
      'case_not_found',
      'case_not_open',
      'payment_refunded',
      'payment_not_approved',
      'payment_order_mismatch',
      'amount_mismatch',
      'order_status_unknown',
      'cancelled_after_settlement',
      'cancelled_with_transaction',
      'idempotency_key_reused',
      'correction_in_progress',
      'previous_outcome_unknown',
      'rule_without_correction',
      'already_corrected',
      'corrections_disabled',
      'target_not_simulator',
      'source_unavailable',
      'interrupted_before_write',
      'not_applied',
      'write_rejected',
      'write_unconfirmed',
      'confirmed_by_read',
      'settled_by_other_transaction',
    ];
    for (const reason of reasons) expect(source).toContain(`'${reason}'`);
    expect(Object.keys(CORRECTION_REASON).sort()).toEqual(reasons.sort());
  });
});

test.each([
  [{ caseId: 1, key: 'painel-1-0', approvedBy: ' Ana ' }, 'Ana'],
  [{ caseId: 0, key: 'painel-1-0', approvedBy: 'Ana' }, null],
  [{ caseId: '1', key: 'painel-1-0', approvedBy: 'Ana' }, null],
  [{ caseId: 1, key: '../x', approvedBy: 'Ana' }, null],
  [{ caseId: 1, key: 'painel-1-0', approvedBy: '  ' }, null],
  [{ caseId: 1, key: 'painel-1-0', approvedBy: 'Ana\nBia' }, null],
  [{ caseId: 1, key: 'painel-1-0', approvedBy: 'a'.repeat(101) }, null],
  [null, null],
])('valida a entrada da ação (%j)', (input, name) => {
  expect(parseInput(input)?.approvedBy ?? null).toBe(name);
});

describe('chamada à API', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function listen(handler: RequestListener) {
    server = createServer(handler);
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const input = { caseId: 1, key: 'painel-1-0', approvedBy: 'Ana' };
  const answering = (status: number, body: string) =>
    listen((_request, response) => response.writeHead(status).end(body));
  const record = (overrides: object = {}) =>
    JSON.stringify({
      correction: {
        caseId: 1,
        idempotencyKey: 'painel-1-0',
        status: 'applied',
        reason: null,
        ...overrides,
      },
    });

  test('envia chave e JSON, sem Origin', async () => {
    const seen: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] =
      [];
    const url = await listen((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        seen.push({ method: request.method, url: request.url, headers: request.headers, body });
        response.end(record());
      });
    });
    expect(await sendCorrection(url, input)).toEqual({
      kind: 'recorded',
      status: 'applied',
      reason: null,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/cases/1/corrections',
      body: '{"approvedBy":"Ana"}',
      headers: { 'idempotency-key': 'painel-1-0', 'content-type': 'application/json' },
    });
    expect(seen[0]?.headers.origin).toBeUndefined();
  });

  test.each([
    [202, 'uncertain', 'write_unconfirmed'],
    [409, 'refused', 'payment_refunded'],
    [502, 'failed', 'source_unavailable'],
  ])('HTTP %s com a tentativa registrada vale o registro', async (code, status, reason) => {
    const url = await answering(code, record({ status, reason }));
    expect(await sendCorrection(url, input)).toEqual({ kind: 'recorded', status, reason });
  });

  test('timeout é resultado sem resposta', async () => {
    const url = await listen(() => {});
    expect(await sendCorrection(url, input, { timeoutMs: 50 })).toEqual({ kind: 'no_response' });
  });

  test.each([
    ['conexão derrubada', undefined],
    ['corpo que não é JSON', [200, '<html>']],
    ['sem a tentativa', [200, '{}']],
    ['de outro caso', [200, record({ caseId: 2 })]],
    ['de outra chave', [200, record({ idempotencyKey: 'outra-chave' })]],
    ['com status desconhecido', [200, record({ status: 'ok' })]],
    ['erro interno', [500, '{"error":"x"}']],
  ] as const)('resposta inválida (%s) é resultado sem resposta', async (_, answer) => {
    const url = answer
      ? await answering(...(answer as [number, string]))
      : await listen((request) => request.socket.destroy());
    expect(await sendCorrection(url, input)).toEqual({ kind: 'no_response' });
  });

  test('4xx sem tentativa é recusa sem escrita', async () => {
    const url = await answering(400, '{"error":"Bad Request"}');
    expect(await sendCorrection(url, input)).toMatchObject({ kind: 'rejected' });
  });
});
