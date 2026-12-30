import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { buildSimulator, createDataset, type Dataset } from '@revenueguard/simulator';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { buildApi } from '../src/app.ts';
import type { CorrectionConfig } from '../src/corrections.ts';
import { type CycleConfig, runCycle } from '../src/cycle.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');

// Banco descartável: os testes nunca tocam nos dados de desenvolvimento.
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let api: FastifyInstance;
let config: CycleConfig;
let corrections: CorrectionConfig;

/** Falhas na próxima escrita. `lost_*` derruba a conexão antes ou depois do efeito. */
let fault: 'lost_before' | 'lost_after' | 'slow' | 'late' | 'rejected' | 'redirect' | undefined;
/** A loja deixa de se identificar como simulador depois de lido o pedido. */
let swapAfterRead: boolean;
let swapped: boolean;
let requests: number;
let redirectTo: string;
let settledElsewhere: boolean;
/** O que a loja faz sozinha entre a leitura e a escrita. */
let beforeWrite: (() => void) | undefined;
let writes: number;
let readsDown: boolean;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  pool = createPool(url.toString());
  await migrate(pool);
});

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.end();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE source_events, orders, payments, sync_cursors, reconciliation_cases,
     reconciliation_runs, resolution_audit`,
  );
  fault = undefined;
  writes = 0;
  requests = 0;
  settledElsewhere = false;
  beforeWrite = undefined;
  readsDown = false;
  swapAfterRead = false;
  swapped = false;
  dataset = createDataset(now);
  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  simulator.addHook('onRequest', async () => {
    requests++;
  });
  simulator.addHook('preHandler', async (request, reply) => {
    if (swapped && request.url === '/__simulator') return reply.send({ simulator: 'outra-loja' });
    if (swapAfterRead && request.url === '/wp-json/wc/v3/orders/1018') swapped = true;
    if (request.method === 'GET' && readsDown && request.url.startsWith('/wp-json/')) {
      return reply.code(401).send({});
    }
    if (request.method !== 'PUT') return;
    writes++;
    // Outra origem dá a baixa entre a leitura e a escrita.
    if (settledElsewhere) settle(1018, 'outra-transacao');
    beforeWrite?.();
    if (fault === 'rejected') return reply.code(400).send({});
    if (fault === 'redirect') return reply.redirect(redirectTo, 307);
    // O efeito acontece depois de o servidor já ter desistido de esperar.
    if (fault === 'late') await sleep(500);
    if (fault === 'lost_before') {
      reply.hijack();
      request.raw.socket.destroy();
    }
  });
  simulator.addHook('onSend', async (request, _reply, payload) => {
    if (request.method === 'PUT' && fault === 'lost_after') request.raw.socket.destroy();
    if (request.method === 'PUT' && fault === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return payload;
  });
  const url = await listen(simulator);
  config = {
    woocommerce: { url, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };
  corrections = { woocommerce: config.woocommerce, mercadoPago: config.mercadoPago };
  api = buildApi(pool, { corrections });
  await runCycle(pool, config, now);
});

afterEach(async () => {
  await api.close();
  await simulator.close();
});

async function listen(app: FastifyInstance) {
  await app.listen({ port: 0, host: '127.0.0.1' });
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

async function caseOf(orderId: number): Promise<number> {
  const { rows } = await pool.query(
    'SELECT id FROM reconciliation_cases WHERE order_external_id = $1',
    [String(orderId)],
  );
  return rows[0].id;
}

async function correct(caseId: number, key: string, approvedBy = 'Ana', target = api) {
  const response = await target.inject({
    method: 'POST',
    url: `/cases/${caseId}/corrections`,
    headers: { 'idempotency-key': key },
    payload: { approvedBy },
  });
  return { code: response.statusCode, ...response.json().correction };
}

function settle(orderId: number, transactionId: string) {
  order(orderId).status = 'processing';
  order(orderId).transaction_id = transactionId;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Faz vencer o prazo em que uma escrita enviada ainda poderia chegar. */
const expireSettleWindow = () =>
  pool.query('UPDATE resolution_audit SET settle_after = clock_timestamp()');

const order = (id: number) => {
  const found = dataset.orders.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Pedido ${id} não existe`);
  return found;
};
const payment = (id: number) => {
  const found = dataset.payments.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Pagamento ${id} não existe`);
  return found;
};
const audit = async () =>
  (await pool.query('SELECT * FROM resolution_audit ORDER BY id')).rows as Record<
    string,
    unknown
  >[];
const caseStatus = async (id: number) =>
  (await pool.query('SELECT status FROM reconciliation_cases WHERE id = $1', [id])).rows[0].status;

test('dá baixa com auditoria, e só a coleta seguinte resolve o caso', async () => {
  const id = await caseOf(1018);
  const modifiedBefore = order(1018).date_modified_gmt;

  const result = await correct(id, 'chave-0001', '  Ana Souza ');
  expect(result).toMatchObject({
    code: 200,
    status: 'applied',
    approvedBy: 'Ana Souza',
    operation: 'mark_order_paid',
    idempotencyKey: 'chave-0001',
    before: { order: { status: 'pending' }, payment: { status: 'approved' } },
    after: { order: { status: 'processing' } },
  });
  expect(result.finishedAt).not.toBeNull();
  expect(order(1018).date_modified_gmt > modifiedBefore).toBe(true);
  expect(await caseStatus(id)).toBe('open');

  expect(await runCycle(pool, config, new Date(now.getTime() + 180_000))).toMatchObject({
    resolved: 1,
  });
  expect(await caseStatus(id)).toBe('resolved');
});

test('reativa o pedido pago que tinha sido cancelado', async () => {
  const result = await correct(await caseOf(1047), 'chave-0001');
  expect(result).toMatchObject({ status: 'applied', before: { order: { status: 'cancelled' } } });
  expect(order(1047).status).toBe('processing');
});

test('repetir a chave devolve o registrado, sem nova escrita', async () => {
  const id = await caseOf(1018);
  const first = await correct(id, 'chave-0001');
  expect(await correct(id, 'chave-0001', 'Outra pessoa')).toEqual(first);
  expect(writes).toBe(1);
  expect(await audit()).toHaveLength(1);
});

test('recusa a mesma chave em outro caso e registra a recusa', async () => {
  await correct(await caseOf(1018), 'chave-0001');
  const other = await caseOf(1074);
  expect(await correct(other, 'chave-0001')).toMatchObject({
    code: 422,
    reason: 'idempotency_key_reused',
  });
  expect(await correct(other, 'chave-0001')).toMatchObject({ code: 422 });
  expect(order(1074).status).toBe('pending');
  expect(writes).toBe(1);
});

test('duas aprovações simultâneas com chaves diferentes escrevem uma vez', async () => {
  const id = await caseOf(1018);
  const results = await Promise.all([correct(id, 'chave-0001'), correct(id, 'chave-0002', 'Bia')]);
  expect(writes).toBe(1);
  expect(results.filter((result) => result.status === 'applied')).toHaveLength(1);
  expect(await audit()).toHaveLength(2);
});

test('duas solicitações simultâneas com a mesma chave escrevem uma vez', async () => {
  const id = await caseOf(1018);
  await Promise.all([correct(id, 'chave-0001'), correct(id, 'chave-0001')]);
  expect(writes).toBe(1);
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'applied' });
  expect(writes).toBe(1);
});

test('com o pedido ocupado, recusa e registra sem consumir a chave', async () => {
  const id = await caseOf(1018);
  const holder = await pool.connect();
  const lock = "hashtext('revenueguard:correction:1018')";
  await holder.query(`SELECT pg_advisory_lock(${lock})`);
  try {
    expect(await correct(id, 'chave-0001')).toMatchObject({
      code: 409,
      reason: 'correction_in_progress',
    });
    expect(writes).toBe(0);
  } finally {
    await holder.query(`SELECT pg_advisory_unlock(${lock})`);
    holder.release();
  }
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'applied' });
  expect(await audit()).toHaveLength(2);
});

test('o banco impede duas tentativas com efeito no mesmo caso', async () => {
  const insert = (key: string) =>
    pool.query(
      `INSERT INTO resolution_audit (case_id, idempotency_key, approved_by, operation, status)
       VALUES (1, $1, 'Ana', 'mark_order_paid', 'pending')`,
      [key],
    );
  await insert('chave-0001');
  await expect(insert('chave-0002')).rejects.toThrow('one_effect_per_case');
});

test('depois de aplicada, outra chave não escreve, mesmo com o caso ainda aberto', async () => {
  const id = await caseOf(1018);
  await correct(id, 'chave-0001');
  order(1018).status = 'pending';
  expect(await correct(id, 'chave-0002')).toMatchObject({
    code: 409,
    reason: 'already_corrected',
  });
  expect(writes).toBe(1);
});

test('pedido que já teve baixa não é escrito', async () => {
  const id = await caseOf(1018);
  order(1018).status = 'completed';
  expect(await correct(id, 'chave-0001')).toMatchObject({ code: 200, status: 'already_settled' });
  expect(writes).toBe(0);
});

test.each(['resolved', 'false_positive'])('recusa caso %s', async (status) => {
  const id = await caseOf(1018);
  await pool.query('UPDATE reconciliation_cases SET status = $2 WHERE id = $1', [id, status]);
  expect(await correct(id, 'chave-0001')).toMatchObject({ code: 409, reason: 'case_not_open' });
  expect(writes).toBe(0);
});

test('aceita caso em investigação', async () => {
  const id = await caseOf(1018);
  await pool.query("UPDATE reconciliation_cases SET status = 'investigating'");
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'applied' });
});

test.each([
  ['reembolso', () => (payment(900_018).transaction_amount_refunded = 10), 'payment_refunded'],
  ['outro valor', () => (order(1018).total = '1.00'), 'amount_mismatch'],
  ['outra moeda', () => (payment(900_018).currency_id = 'USD'), 'amount_mismatch'],
  ['status desconhecido', () => (order(1018).status = 'trash'), 'order_status_unknown'],
])('recusa evidência alterada: %s', async (_, change, reason) => {
  const id = await caseOf(1018);
  change();
  expect(await correct(id, 'chave-0001')).toMatchObject({ code: 409, status: 'refused', reason });
  expect(writes).toBe(0);
  expect(await audit()).toMatchObject([{ approved_by: 'Ana', reason }]);
});

test('caso inexistente é recusado e registrado', async () => {
  expect(await correct(999_999, 'chave-0001')).toMatchObject({
    code: 404,
    reason: 'case_not_found',
  });
  expect(await audit()).toHaveLength(1);
});

test('fonte fora do ar antes de escrever vira falha registrada', async () => {
  const id = await caseOf(1018);
  readsDown = true;
  expect(await correct(id, 'chave-0001')).toMatchObject({
    code: 502,
    status: 'failed',
    reason: 'source_unavailable',
  });
  expect(writes).toBe(0);
  readsDown = false;
  expect(await correct(id, 'chave-0002')).toMatchObject({ status: 'applied' });
});

test.each(['lost_after', 'slow'] as const)(
  'resposta perdida com efeito (%s): confirma por leitura',
  async (kind) => {
    const id = await caseOf(1018);
    fault = kind;
    const target = buildApi(pool, { corrections: { ...corrections, writeTimeoutMs: 100 } });
    expect(await correct(id, 'chave-0001', 'Ana', target)).toMatchObject({
      status: 'applied',
      reason: 'confirmed_by_read',
    });
    expect(writes).toBe(1);
    await target.close();
  },
);

test('resposta perdida sem efeito: só conclui depois do prazo, sem nova escrita antes', async () => {
  const id = await caseOf(1018);
  fault = 'lost_before';
  expect(await correct(id, 'chave-0001')).toMatchObject({ code: 202, status: 'uncertain' });
  expect(writes).toBe(1);

  fault = undefined;
  expect(await correct(id, 'chave-0001')).toMatchObject({ code: 202, status: 'uncertain' });
  expect(await correct(id, 'chave-0002')).toMatchObject({ reason: 'previous_outcome_unknown' });
  expect(writes).toBe(1);

  await expireSettleWindow();
  // A mesma chave só relê; nunca escreve de novo.
  expect(await correct(id, 'chave-0001')).toMatchObject({
    status: 'failed',
    reason: 'not_applied',
  });
  expect(writes).toBe(1);
  expect(await correct(id, 'chave-0003')).toMatchObject({ status: 'applied' });
  expect(writes).toBe(2);
});

test('efeito que chega depois do timeout é registrado como aplicado', async () => {
  const id = await caseOf(1018);
  fault = 'late';
  const target = buildApi(pool, { corrections: { ...corrections, writeTimeoutMs: 100 } });
  expect(await correct(id, 'chave-0001', 'Ana', target)).toMatchObject({ status: 'uncertain' });
  expect(await correct(id, 'chave-0001', 'Ana', target)).toMatchObject({ status: 'uncertain' });
  expect(order(1018).status).toBe('pending');
  // O prazo conta o timeout e a margem padrão.
  const { rows } = await pool.query(
    'SELECT extract(epoch FROM settle_after - requested_at) AS seconds FROM resolution_audit',
  );
  expect(Number(rows[0].seconds)).toBeGreaterThanOrEqual(65.1);

  await vi.waitFor(() => expect(order(1018).status).toBe('processing'), { timeout: 3000 });
  fault = undefined;
  expect(await correct(id, 'chave-0001', 'Ana', target)).toMatchObject({
    status: 'applied',
    reason: 'confirmed_by_read',
  });
  expect(writes).toBe(1);
  await target.close();
});

test('incerto aplicado depois é reconhecido sem nova escrita', async () => {
  const id = await caseOf(1018);
  fault = 'lost_before';
  await correct(id, 'chave-0001');
  settle(1018, '900018');
  fault = undefined;
  expect(await correct(id, 'chave-0002')).toMatchObject({ code: 409, reason: 'already_corrected' });
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'applied' });
  expect(writes).toBe(1);
});

test('incerto com a loja ilegível continua incerto e bloqueia nova escrita', async () => {
  const id = await caseOf(1018);
  fault = 'lost_before';
  await correct(id, 'chave-0001');
  fault = undefined;
  await expireSettleWindow();
  readsDown = true;
  expect(await correct(id, 'chave-0002')).toMatchObject({ reason: 'previous_outcome_unknown' });
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'uncertain' });
  expect(writes).toBe(1);
});

test.each([
  ['outro pagamento', '900600'],
  ['baixa manual, sem transação', ''],
])('não se atribui a baixa de outra origem: %s', async (_, transactionId) => {
  const id = await caseOf(1018);
  fault = 'lost_before';
  await correct(id, 'chave-0001');
  settle(1018, transactionId);
  fault = undefined;
  expect(await correct(id, 'chave-0001')).toMatchObject({
    code: 200,
    status: 'already_settled',
    reason: 'settled_by_other_transaction',
  });
  expect(writes).toBe(1);
});

test('baixa de outra origem entre a leitura e a escrita não vira applied', async () => {
  settledElsewhere = true;
  expect(await correct(await caseOf(1018), 'chave-0001')).toMatchObject({
    status: 'already_settled',
    reason: 'settled_by_other_transaction',
    after: { order: { transactionId: 'outra-transacao' } },
  });
});

/** Um segundo pagamento aprovado do pedido 1018 abre um segundo caso. */
async function secondCase(): Promise<number> {
  dataset.payments.push({
    ...payment(900_018),
    id: 900_600,
    date_last_updated: now.toISOString(),
  });
  await runCycle(pool, config, new Date(now.getTime() + 60_000));
  const { rows } = await pool.query(
    "SELECT id FROM reconciliation_cases WHERE payment_external_id = '900600'",
  );
  return rows[0].id;
}

test('dois pagamentos do pedido: com a primeira incerta, a segunda não escreve', async () => {
  const first = await caseOf(1018);
  const second = await secondCase();
  fault = 'late';
  const target = buildApi(pool, { corrections: { ...corrections, writeTimeoutMs: 100 } });
  expect(await correct(first, 'chave-0001', 'Ana', target)).toMatchObject({ status: 'uncertain' });
  expect(await correct(second, 'chave-0002', 'Bia', target)).toMatchObject({
    code: 409,
    reason: 'previous_outcome_unknown',
  });

  await vi.waitFor(() => expect(order(1018).status).toBe('processing'), { timeout: 3000 });
  fault = undefined;
  expect(await correct(second, 'chave-0003', 'Bia', target)).toMatchObject({
    status: 'already_settled',
  });
  expect(writes).toBe(1);
  expect((await audit()).filter((row) => row.status === 'applied')).toMatchObject([
    { idempotency_key: 'chave-0001' },
  ]);
  await target.close();
});

test('o pendente do segundo caso não toma para si a baixa do primeiro', async () => {
  const second = await secondCase();
  await orphan(second, { payment: { externalId: '900600' } });
  settle(1018, '900018');
  expect(await correct(second, 'chave-orfa')).toMatchObject({
    status: 'already_settled',
    reason: 'settled_by_other_transaction',
  });
  expect(writes).toBe(0);
});

test('o banco impede duas escritas em aberto no mesmo pedido', async () => {
  const insert = (caseId: number, key: string) =>
    pool.query(
      `INSERT INTO resolution_audit
         (case_id, order_external_id, idempotency_key, approved_by, operation, status)
       VALUES ($1, '1018', $2, 'Ana', 'mark_order_paid', 'uncertain')`,
      [caseId, key],
    );
  await insert(1, 'chave-0001');
  await expect(insert(2, 'chave-0002')).rejects.toThrow('one_unfinished_per_order');
});

test('rejeição da loja vira falha, e outra chave pode tentar', async () => {
  const id = await caseOf(1018);
  fault = 'rejected';
  expect(await correct(id, 'chave-0001')).toMatchObject({
    status: 'failed',
    reason: 'write_rejected',
  });
  fault = undefined;
  expect(await correct(id, 'chave-0002')).toMatchObject({ status: 'applied' });
});

const sent = { payment: { externalId: '900018' } };

/** O que sobra no banco quando o processo morre no meio de uma tentativa. */
async function orphan(caseId: number, before: object | null) {
  await pool.query(
    `INSERT INTO resolution_audit
       (case_id, order_external_id, idempotency_key, approved_by, operation, status, before)
     VALUES ($1, '1018', 'chave-orfa', 'Ana', 'mark_order_paid', 'pending', $2)`,
    [caseId, before && JSON.stringify(before)],
  );
}

test('queda antes da escrita não deixa o caso travado', async () => {
  const id = await caseOf(1018);
  await orphan(id, null);
  expect(await correct(id, 'chave-0002')).toMatchObject({ status: 'applied' });
  expect(await audit()).toMatchObject([
    { status: 'failed', reason: 'interrupted_before_write' },
    { status: 'applied' },
  ]);
});

test('queda durante a escrita: o pendente espera o prazo para ser dado como não aplicado', async () => {
  const id = await caseOf(1018);
  await orphan(id, sent);
  await pool.query("UPDATE resolution_audit SET settle_after = now() + interval '1 minute'");
  expect(await correct(id, 'chave-orfa')).toMatchObject({ code: 202, status: 'pending' });
  expect(await correct(id, 'chave-0002')).toMatchObject({ reason: 'previous_outcome_unknown' });
  expect(writes).toBe(0);
  await expireSettleWindow();
  expect(await correct(id, 'chave-orfa')).toMatchObject({ reason: 'not_applied' });
  expect(await correct(id, 'chave-0003')).toMatchObject({ status: 'applied' });
});

test('queda depois da escrita é concluída por leitura, sem escrever de novo', async () => {
  const id = await caseOf(1018);
  await orphan(id, sent);
  settle(1018, '900018');
  expect(await correct(id, 'chave-orfa')).toMatchObject({
    status: 'applied',
    reason: 'confirmed_by_read',
  });
  expect(writes).toBe(0);
});

/** A loja cancela o pedido e mantém a transação da baixa. */
function cancelPaid(orderId: number, transactionId: string) {
  settle(orderId, transactionId);
  order(orderId).status = 'cancelled';
}

test('caso já aberto de pedido cancelado depois da baixa: recusa e encerra', async () => {
  const id = await caseOf(1018);
  cancelPaid(1018, '900018');
  order(1018).date_modified_gmt = later(1).toISOString().slice(0, 19);

  // Antes de a coleta encerrar o caso, que ainda está aberto.
  expect(await correct(id, 'chave-0001')).toMatchObject({
    code: 409,
    status: 'refused',
    reason: 'cancelled_after_settlement',
  });
  expect(writes).toBe(0);
  expect(order(1018).status).toBe('cancelled');

  expect(await cycle(10)).toMatchObject({ opened: 0, resolved: 1 });
  expect(await cycle(20)).toMatchObject({ opened: 0, resolved: 0 });
  const { cases, reconciled: total } = await list('resolved');
  expect(cases).toMatchObject([
    { orderId: '1018', resolution: 'cancelled_after_settlement', reconciledCents: null },
  ]);
  expect(total).toEqual([]);
  expect(await correct(id, 'chave-0002')).toMatchObject({ reason: 'case_not_open' });
  expect(writes).toBe(0);
});

test('não reativa o pedido cancelado que registra a baixa de outra cobrança', async () => {
  const second = await secondCase();
  cancelPaid(1018, '900018');
  expect(await correct(second, 'chave-0001')).toMatchObject({
    status: 'refused',
    reason: 'cancelled_with_transaction',
  });
  expect(writes).toBe(0);

  // O painel recebe a transação do pedido para não oferecer a ação.
  touch(1018, 2, {});
  await cycle(10);
  expect((await list('open')).cases).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ paymentId: '900600', orderTransactionId: '900018' }),
    ]),
  );
});

test('correção aplicada e pedido cancelado antes da coleta não vira reconciliado', async () => {
  const id = await caseOf(1018);
  await correct(id, 'chave-0001');
  touch(1018, 1, { status: 'cancelled' });
  expect(await cycle(10)).toMatchObject({ resolved: 1 });
  expect(await reconciled()).toEqual([]);
  expect((await list('resolved')).cases).toMatchObject([
    { resolution: 'cancelled_after_settlement' },
  ]);
});

test('escrita sem resposta, aplicada e depois cancelada, não vira not_applied', async () => {
  const id = await caseOf(1018);
  fault = 'lost_before';
  await correct(id, 'chave-0001');
  cancelPaid(1018, '900018');
  fault = undefined;
  await expireSettleWindow();
  expect(await correct(id, 'chave-0001')).toMatchObject({
    status: 'applied',
    reason: 'confirmed_by_read',
  });
  expect(writes).toBe(1);
});

test('transação gravada antes da escrita perdida não prova que ela teve efeito', async () => {
  const id = await caseOf(1018);
  order(1018).transaction_id = '900018';
  fault = 'lost_before';
  expect(await correct(id, 'chave-0001')).toMatchObject({
    status: 'uncertain',
    before: { order: { status: 'pending', transactionId: '900018' } },
  });
  order(1018).status = 'cancelled';
  fault = undefined;
  await expireSettleWindow();
  expect(await correct(id, 'chave-0001')).toMatchObject({
    status: 'failed',
    reason: 'not_applied',
  });
  expect(writes).toBe(1);
});

test.each([
  ['a mesma transação', '900018'],
  ['outra transação', '900600'],
])('baixa e cancelamento antes do PUT, com %s: não reativa nem aplica', async (_, transaction) => {
  beforeWrite = () => cancelPaid(1018, transaction);
  expect(await correct(await caseOf(1018), 'chave-0001')).toMatchObject({
    status: 'failed',
    reason: 'write_rejected',
    after: { order: { status: 'cancelled', transactionId: transaction } },
  });
  expect(order(1018)).toMatchObject({ status: 'cancelled', transaction_id: transaction });
  expect(writes).toBe(1);
});

test('escrita rejeitada não toma para si a baixa que a loja fez', async () => {
  fault = 'rejected';
  beforeWrite = () => settle(1018, '900018');
  expect(await correct(await caseOf(1018), 'chave-0001')).toMatchObject({
    status: 'already_settled',
    reason: 'write_rejected',
  });
});

test('escrita rejeitada e loja ilegível na releitura: falha, sem ficar em aberto', async () => {
  fault = 'rejected';
  beforeWrite = () => {
    readsDown = true;
  };
  expect(await correct(await caseOf(1018), 'chave-0001')).toMatchObject({
    status: 'failed',
    reason: 'write_rejected',
  });
});

test('sem configuração de simulador, recusa sem tocar na loja', async () => {
  const id = await caseOf(1018);
  const disabled = buildApi(pool);
  expect(await correct(id, 'chave-0001', 'Ana', disabled)).toMatchObject({
    code: 403,
    reason: 'corrections_disabled',
  });
  expect(writes).toBe(0);
  await disabled.close();
});

test('loja que não se identifica como simulador é recusada antes de escrever', async () => {
  const requests: string[] = [];
  const store = Fastify();
  store.addHook('onRequest', async (request) => {
    requests.push(`${request.method} ${request.url}`);
  });
  const url = await listen(store);
  const target = buildApi(pool, {
    corrections: { ...corrections, woocommerce: { ...config.woocommerce, url } },
  });
  expect(await correct(await caseOf(1018), 'chave-0001', 'Ana', target)).toMatchObject({
    code: 403,
    reason: 'target_not_simulator',
  });
  expect(requests).toEqual(['GET /__simulator']);
  await target.close();
  await store.close();
});

test('alvo trocado entre a primeira identificação e a escrita não é escrito', async () => {
  const id = await caseOf(1018);
  swapAfterRead = true;
  expect(await correct(id, 'chave-0001')).toMatchObject({
    code: 403,
    status: 'refused',
    reason: 'target_not_simulator',
    before: { order: { status: 'pending' } },
    after: null,
  });
  expect(writes).toBe(0);
  expect(order(1018).status).toBe('pending');
  expect((await audit())[0]?.finished_at).not.toBeNull();

  // Nem o caso nem o pedido ficam travados.
  swapAfterRead = false;
  swapped = false;
  expect(await correct(id, 'chave-0001')).toMatchObject({ status: 'refused' });
  expect(await correct(id, 'chave-0002')).toMatchObject({ status: 'applied' });
  expect(writes).toBe(1);
});

test('endereço fora da máquina é recusado sem nenhuma chamada', async () => {
  const target = buildApi(pool, {
    corrections: {
      ...corrections,
      woocommerce: { ...config.woocommerce, url: 'https://loja.example' },
    },
  });
  expect(await correct(await caseOf(1018), 'chave-0001', 'Ana', target)).toMatchObject({
    reason: 'target_not_simulator',
  });
  expect(writes).toBe(0);
  await target.close();
});

test('endereço fora da lista é recusado mesmo que ali responda o simulador', async () => {
  // 0.0.0.0 chega ao mesmo simulador, mas não está entre os endereços locais aceitos.
  const url = config.woocommerce.url.replace('127.0.0.1', '0.0.0.0');
  const target = buildApi(pool, {
    corrections: { ...corrections, woocommerce: { ...config.woocommerce, url } },
  });
  const id = await caseOf(1018);
  requests = 0;
  expect(await correct(id, 'chave-0001', 'Ana', target)).toMatchObject({
    reason: 'target_not_simulator',
  });
  expect(requests).toBe(0);
  await target.close();
});

/** Outro servidor, que registra tudo o que recebe. */
function recordingStore() {
  const received: string[] = [];
  const store = Fastify();
  store.addHook('onRequest', async (request) => {
    received.push(`${request.method} ${request.url}`);
  });
  return { store, received };
}

test('a escrita não segue redirecionamento', async () => {
  const elsewhere = recordingStore();
  redirectTo = `${await listen(elsewhere.store)}/wp-json/wc/v3/orders/1018`;
  fault = 'redirect';
  expect(await correct(await caseOf(1018), 'chave-0001')).toMatchObject({ status: 'uncertain' });
  expect(elsewhere.received).toEqual([]);
  await elsewhere.store.close();
});

test('a identificação do simulador não segue redirecionamento', async () => {
  const front = recordingStore();
  front.store.get('/__simulator', async (_request, reply) =>
    reply.redirect(`${config.woocommerce.url}/__simulator`, 307),
  );
  const url = await listen(front.store);
  const target = buildApi(pool, {
    corrections: { ...corrections, woocommerce: { ...config.woocommerce, url } },
  });
  expect(await correct(await caseOf(1018), 'chave-0001', 'Ana', target)).toMatchObject({
    reason: 'target_not_simulator',
  });
  expect(front.received).toEqual(['GET /__simulator']);
  await target.close();
  await front.store.close();
});

test.each(['/cases', '/health'])('GET %s recusa Host que não é local', async (url) => {
  const response = await api.inject({ url, headers: { host: 'site.example:4000' } });
  expect(response.statusCode).toBe(403);
  expect(response.json()).toEqual({ error: 'host_not_allowed' });
});

test.each(['Ana\u0000', 'Ana\nBia', 'Ana\u0085'])(
  'nome com caractere de controle (%j) é recusado',
  async (approvedBy) => {
    const response = await api.inject({
      method: 'POST',
      url: `/cases/${await caseOf(1018)}/corrections`,
      headers: { 'idempotency-key': 'chave-0001' },
      payload: { approvedBy },
    });
    expect(response.statusCode).toBe(400);
    expect(writes).toBe(0);
  },
);

test.each([
  ['sem nome', { headers: { 'idempotency-key': 'chave-0001' }, payload: {} }, 400],
  [
    'nome em branco',
    { headers: { 'idempotency-key': 'chave-0001' }, payload: { approvedBy: ' ' } },
    400,
  ],
  ['sem chave', { headers: {}, payload: { approvedBy: 'Ana' } }, 400],
  [
    'texto simples',
    {
      headers: { 'idempotency-key': 'chave-0001', 'content-type': 'text/plain' },
      payload: '{"approvedBy":"Ana"}',
    },
    415,
  ],
  [
    'com Origin',
    {
      headers: { 'idempotency-key': 'chave-0001', origin: 'http://site.example' },
      payload: { approvedBy: 'Ana' },
    },
    403,
  ],
  [
    'outro Host',
    {
      headers: { 'idempotency-key': 'chave-0001', host: 'site.example:4000' },
      payload: { approvedBy: 'Ana' },
    },
    403,
  ],
])('pedido inválido (%s) não chega à loja', async (_, request, code) => {
  const response = await api.inject({
    method: 'POST',
    url: `/cases/${await caseOf(1018)}/corrections`,
    ...request,
  });
  expect(response.statusCode).toBe(code);
  expect(response.headers['access-control-allow-origin']).toBeUndefined();
  expect(writes).toBe(0);
  expect(await audit()).toHaveLength(0);
});

const list = async (status: string) =>
  (await api.inject({ url: `/cases?status=${status}` })).json();

test('GET /cases expõe o histórico sem os dados brutos e reconcilia só o que foi confirmado', async () => {
  const corrected = await caseOf(1018);
  await correct(corrected, 'chave-0001');
  // Outro caminho: a baixa do 1074 acontece sem correção.
  settle(1074, 'baixa-manual');
  order(1074).date_modified_gmt = new Date(now.getTime() + 60_000).toISOString().slice(0, 19);

  const before = await list('open');
  expect(before.reconciled).toEqual([]);
  const item = before.cases.find((entry: { id: number }) => entry.id === corrected);
  expect(item.refundedCents).toBe(0);
  expect(Object.keys(item.corrections[0]).sort()).toEqual([
    'approvedBy',
    'finishedAt',
    'id',
    'idempotencyKey',
    'orderStatusAfter',
    'orderStatusBefore',
    'reason',
    'requestedAt',
    'status',
  ]);
  expect(item.corrections[0]).toMatchObject({
    approvedBy: 'Ana',
    status: 'applied',
    orderStatusBefore: 'pending',
    orderStatusAfter: 'processing',
  });

  await runCycle(pool, config, new Date(now.getTime() + 180_000));
  const after = await list('resolved');
  expect(after.cases).toHaveLength(2);
  expect(after.reconciled).toEqual([{ currency: 'BRL', cents: item.exposedCents }]);
});

test('GET /cases traz o reembolso parcial coletado', async () => {
  payment(900_018).transaction_amount_refunded = 10;
  payment(900_018).date_last_updated = now.toISOString();
  await runCycle(pool, config, new Date(now.getTime() + 60_000));
  const { cases } = await list('open');
  expect(cases.find((entry: { orderId: string }) => entry.orderId === '1018')).toMatchObject({
    refundedCents: 1000,
    corrections: [],
  });
});

/** Depois de qualquer escrita no simulador, que carimba o relógio real. */
const later = (minute: number) => new Date(Math.max(now.getTime(), Date.now()) + minute * 60_000);

/** Altera um pedido do simulador como uma fonte real faria: com nova data de modificação. */
function touch(orderId: number, minute: number, change: object) {
  Object.assign(order(orderId), change, {
    date_modified_gmt: later(minute).toISOString().slice(0, 19),
  });
}
function touchPayment(paymentId: number, minute: number, change: object) {
  Object.assign(payment(paymentId), change, {
    date_last_updated: later(minute).toISOString(),
  });
}
const cycle = (minute: number) => runCycle(pool, config, later(minute));
const reconciled = async () => (await list('resolved')).reconciled;

test('outra transação depois da correção aplicada não conta', async () => {
  await correct(await caseOf(1018), 'chave-0001');
  touch(1018, 1, { transaction_id: 'outra-transacao' });
  await cycle(10);
  const { cases, reconciled: total } = await list('resolved');
  expect(cases).toMatchObject([{ orderId: '1018', reconciledCents: null }]);
  expect(total).toEqual([]);
});

test('cobrança que voltou a divergir sai do reconciliado enquanto há caso ativo', async () => {
  const id = await caseOf(1018);
  await correct(id, 'chave-0001');
  await cycle(3);
  expect(await reconciled()).toEqual([{ currency: 'BRL', cents: 38_990 }]);

  touch(1018, 4, { status: 'pending', transaction_id: '' });
  await cycle(10);
  expect((await list('open')).cases).toEqual(
    expect.arrayContaining([expect.objectContaining({ orderId: '1018' })]),
  );
  expect(await reconciled()).toEqual([]);

  // A mesma cobrança, corrigida de novo em um segundo caso, conta uma vez só.
  const { rows } = await pool.query(
    "SELECT id FROM reconciliation_cases WHERE order_external_id = '1018' AND status = 'open'",
  );
  expect(await correct(rows[0].id, 'chave-0002')).toMatchObject({ status: 'applied' });
  // O simulador carimbou a baixa com o relógio real, anterior à alteração simulada acima.
  touch(1018, 12, {});
  await cycle(20);
  expect((await list('resolved')).cases).toHaveLength(2);
  expect(await reconciled()).toEqual([{ currency: 'BRL', cents: 38_990 }]);
});

test('reembolso parcial depois da correção limita o valor ao líquido', async () => {
  await correct(await caseOf(1018), 'chave-0001');
  touchPayment(900_018, 1, { transaction_amount_refunded: 10 });
  await cycle(3);
  expect(await reconciled()).toEqual([{ currency: 'BRL', cents: 37_990 }]);
});

test('correção aplicada com pagamento que deixou de valer não conta', async () => {
  await correct(await caseOf(1018), 'chave-0001');
  touchPayment(900_018, 1, { status: 'refunded', transaction_amount_refunded: 389.9 });
  await cycle(3);
  expect((await list('resolved')).cases).toMatchObject([
    { resolution: 'payment_not_effective', reconciledCents: null },
  ]);
  expect(await reconciled()).toEqual([]);
});

test('a fila não compara centavos de moedas diferentes', async () => {
  // Em USD o 1018 vale 38.990 centavos; em BRL o 1074 vale menos, mas vem antes pela moeda.
  const { cases } = await list('open');
  const [small, large] = [1074, 1018].map((id) => String(id));
  await pool.query(
    `UPDATE reconciliation_cases SET priority = 'high',
       currency = CASE order_external_id WHEN $1 THEN 'BRL' ELSE 'USD' END
     WHERE order_external_id IN ($1, $2)`,
    [small, large],
  );
  const sorted: { orderId: string; priority: string; currency: string; exposedCents: number }[] = (
    await list('open')
  ).cases;
  expect(sorted).toHaveLength(cases.length);
  const firstHigh = sorted.findIndex((item) => item.priority === 'high');
  expect(sorted.slice(firstHigh).every((item) => item.priority === 'high')).toBe(true);
  const high = sorted.slice(firstHigh);
  expect(high.map((item) => item.currency)).toEqual(high.map((item) => item.currency).toSorted());
  expect(sorted.findIndex((item) => item.orderId === small)).toBeLessThan(
    sorted.findIndex((item) => item.orderId === large),
  );
});

test('moedas diferentes são totalizadas à parte', async () => {
  touch(1074, 1, { currency: 'USD' });
  touchPayment(900_074, 1, { currency_id: 'USD' });
  // Os casos já abertos guardam a moeda antiga; a detecção recomeça com a nova.
  await pool.query('TRUNCATE reconciliation_cases');
  await cycle(2);
  await correct(await caseOf(1018), 'chave-0001');
  expect(await correct(await caseOf(1074), 'chave-0002')).toMatchObject({ status: 'applied' });
  touch(1074, 5, {});
  await cycle(10);
  expect(await reconciled()).toEqual([
    { currency: 'BRL', cents: 38_990 },
    { currency: 'USD', cents: 26_110 },
  ]);
});
