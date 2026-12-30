import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  buildSimulator,
  createDataset,
  type Dataset,
  GOOGLE_SIMULATED,
} from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { googleSource, metaSource, runAdsCycle } from '../src/ads.ts';
import { buildApi } from '../src/app.ts';
import { type CycleConfig, runCycle, SourceError } from '../src/cycle.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

// Dados simulados.
// WooCommerce e Mercado Pago esperam de verdade entre as tentativas (3,5 s ao todo).
vi.setConfig({ testTimeout: 30_000 });
const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const nextDay = later(24 * 60);
const META_ACCOUNT = createDataset(now).meta.account.id;

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let url: string;
let config: CycleConfig;

/**
 * O que a fonte passa a fazer nos caminhos que começam por `path`, depois de atender `skip`
 * chamadas: responder com um status ou derrubar a conexão.
 */
let fault: { path: string; status: number | 'drop'; times: number; skip: number } | undefined;
let received: string[];

/** A escrita na loja responde `status`, com ou sem ter dado a baixa antes. */
let writeFault: { status: number; applied: boolean } | undefined;
let writes: number;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  const target = new URL(databaseUrl);
  target.pathname = `/${database}`;
  pool = createPool(target.toString());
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
     reconciliation_runs, resolution_audit, campaign_snapshots`,
  );
  fault = undefined;
  writeFault = undefined;
  writes = 0;
  received = [];
  dataset = createDataset(now);
  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  simulator.addHook('onRequest', async (request, reply) => {
    received.push(request.url);
    if (!fault || fault.times === 0 || !request.url.startsWith(fault.path)) return;
    if (fault.skip > 0) {
      fault.skip--;
      return;
    }
    fault.times--;
    if (fault.status !== 'drop') return reply.code(fault.status).send({});
    reply.hijack();
    request.raw.destroy();
  });
  simulator.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'PUT') return;
    writes++;
    if (!writeFault) return;
    if (writeFault.applied) {
      const { transaction_id } = request.body as { transaction_id: string };
      Object.assign(order(1018), { status: 'processing', transaction_id });
    }
    return reply.code(writeFault.status).send({});
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    woocommerce: { url, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };
});

afterEach(() => simulator.close());

const order = (id: number) => {
  const found = dataset.orders.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Pedido ${id} não existe`);
  return found;
};

/** Uma venda que ainda não foi coletada: aparece no banco se algo da coleta for gravado. */
function newSale() {
  const payment = dataset.payments.find((candidate) => candidate.id === 900_018);
  if (!payment) throw new Error('sem dados');
  const at = later(60).toISOString();
  dataset.orders.push({ ...order(1018), id: 5000, date_modified_gmt: at.slice(0, 19) });
  dataset.payments.push({
    ...payment,
    id: 905_000,
    external_reference: 'WC-5000',
    date_last_updated: at,
  });
}
const newSaleStored = async () =>
  (
    await pool.query(
      `SELECT (SELECT count(*)::int FROM orders WHERE external_id = '5000') AS orders,
         (SELECT count(*)::int FROM payments WHERE external_id = '905000') AS payments`,
    )
  ).rows[0];

/** Tudo o que uma coleta grava. Uma coleta que falha não muda nada disso. */
const TABLES = [
  'source_events',
  'orders',
  'payments',
  'sync_cursors',
  'reconciliation_cases',
  'reconciliation_runs',
  'campaign_snapshots',
];
const state = () =>
  Promise.all(
    TABLES.map(async (table) => {
      const { rows } = await pool.query(`SELECT * FROM ${table} t ORDER BY t::text`);
      return rows;
    }),
  );

const failure = (run: Promise<unknown>) =>
  run.then(
    () => {
      throw new Error('a coleta deveria ter falhado');
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(SourceError);
      return String(error);
    },
  );

const google = () =>
  googleSource({
    url,
    tokenUrl: `${url}/token`,
    ...GOOGLE_SIMULATED,
    customerId: dataset.google.account.customerId,
    retryDelayMs: 1,
  });
const meta = () =>
  metaSource({
    url,
    accessToken: 'SIMULADO-meta',
    accountId: dataset.meta.account.id,
    retryDelayMs: 1,
  });

type Source = {
  name: string;
  /** Caminho em que a falha é injetada. */
  path: string;
  /** Chamadas ao caminho atendidas antes da falha, para ela acontecer no meio da coleta. */
  skip?: number;
  collect: (at: Date) => Promise<unknown>;
};
const cycle = (at: Date) => runCycle(pool, config, at);
const SOURCES: Source[] = [
  { name: 'WooCommerce', path: '/wp-json/wc/v3/orders', collect: cycle },
  { name: 'Mercado Pago', path: '/v1/payments/search', collect: cycle },
  { name: 'Meta', path: '/v27.0/', collect: (at) => runAdsCycle(pool, meta(), at) },
  {
    name: 'Meta (insights)',
    path: `/v27.0/act_${META_ACCOUNT}/insights`,
    collect: (at) => runAdsCycle(pool, meta(), at),
  },
  { name: 'Google (token)', path: '/token', collect: (at) => runAdsCycle(pool, google(), at) },
  { name: 'Google (conta)', path: '/v26/', collect: (at) => runAdsCycle(pool, google(), at) },
  {
    name: 'Google (gasto)',
    path: '/v26/',
    skip: 1,
    collect: (at) => runAdsCycle(pool, google(), at),
  },
];
const callsTo = (path: string) => received.filter((request) => request.startsWith(path)).length;

/** 401 e 403 não se repetem; 429 e 503 são tentados quatro vezes. */
const STATUSES = [
  [401, 1],
  [403, 1],
  [429, 4],
  [503, 4],
] as const;

test.each(
  SOURCES.flatMap((source) => STATUSES.map(([status, calls]) => ({ source, status, calls }))),
)(
  '$source.name com HTTP $status: $calls chamada(s), nada gravado, e a coleta seguinte funciona',
  async ({ source, status, calls }) => {
    const { path, skip = 0 } = source;
    await source.collect(now);
    const before = await state();
    newSale();
    received = [];
    fault = { path, status, times: Number.POSITIVE_INFINITY, skip };

    // O token do Google explica o 401 com texto próprio, sem o número.
    const reason =
      source.path === '/token' && status === 401 ? 'cliente OAuth recusado' : `HTTP ${status}`;
    expect(await failure(source.collect(nextDay))).toContain(reason);
    expect(callsTo(path)).toBe(skip + calls);
    expect(await state()).toEqual(before);

    fault = undefined;
    expect(await source.collect(nextDay)).not.toBeNull();
    // A venda nova era coletável: só a falha a deixou de fora.
    if (source.collect === cycle) expect(await newSaleStored()).toEqual({ orders: 1, payments: 1 });
  },
);

test.each(SOURCES)(
  '$name fora do ar: 4 chamadas, nada gravado, e a coleta seguinte funciona',
  async (source) => {
    const { path, skip = 0 } = source;
    await source.collect(now);
    const before = await state();
    newSale();
    received = [];
    fault = { path, status: 'drop', times: Number.POSITIVE_INFINITY, skip };

    expect(await failure(source.collect(nextDay))).toContain('após 4 tentativas');
    expect(callsTo(path)).toBe(skip + 4);
    expect(await state()).toEqual(before);

    fault = undefined;
    expect(await source.collect(nextDay)).not.toBeNull();
    if (source.collect === cycle) expect(await newSaleStored()).toEqual({ orders: 1, payments: 1 });
  },
);

test.each(SOURCES)('$name: um 429 passageiro não faz a coleta falhar', async (source) => {
  fault = { path: source.path, status: 429, times: 1, skip: source.skip ?? 0 };
  expect(await source.collect(now)).not.toBeNull();
  expect(fault.times).toBe(0);
});

test('cobrança e pedido repetidos e fora de ordem na mesma coleta valem pela versão mais nova', async () => {
  const payment = dataset.payments.find((candidate) => candidate.id === 900_018);
  if (!payment) throw new Error('sem dados');
  const hourBefore = (value: string) => new Date(Date.parse(value) - 3_600_000).toISOString();
  const olderPayment = {
    ...payment,
    status: 'pending',
    date_last_updated: hourBefore(payment.date_last_updated),
  };
  const olderOrder = {
    ...order(1018),
    status: 'processing',
    date_modified_gmt: hourBefore(`${order(1018).date_modified_gmt}Z`).slice(0, 19),
  };
  // A versão antiga chega depois da nova, e as duas chegam de novo.
  dataset.payments.push(olderPayment, { ...payment }, { ...olderPayment });
  dataset.orders.push(olderOrder, { ...order(1018), status: 'pending' }, { ...olderOrder });

  expect(await runCycle(pool, config, now)).toMatchObject({ opened: 3 });

  const { rows } = await pool.query(
    `SELECT source, count(*)::int AS versions FROM source_events
     WHERE external_id IN ('900018', '1018') GROUP BY source ORDER BY source`,
  );
  expect(rows).toEqual([
    { source: 'mercado_pago', versions: 2 },
    { source: 'woocommerce', versions: 2 },
  ]);
  const current = await pool.query(
    `SELECT (SELECT status FROM payments WHERE external_id = '900018') AS payment,
       (SELECT status FROM orders WHERE external_id = '1018') AS "order",
       (SELECT count(*)::int FROM reconciliation_cases WHERE payment_external_id = '900018') AS cases`,
  );
  expect(current.rows[0]).toEqual({ payment: 'approved', order: 'pending', cases: 1 });
});

async function correct(key: string) {
  const { rows } = await pool.query(
    "SELECT id FROM reconciliation_cases WHERE order_external_id = '1018'",
  );
  const api = buildApi(pool, {
    corrections: { woocommerce: config.woocommerce, mercadoPago: config.mercadoPago },
  });
  const response = await api.inject({
    method: 'POST',
    url: `/cases/${rows[0].id}/corrections`,
    headers: { 'idempotency-key': key },
    payload: { approvedBy: 'Ana' },
  });
  await api.close();
  return response.json().correction;
}

// Sem resposta de sucesso não dá para saber se houve efeito: a loja é relida, e nada é reescrito.
test.each([500, 502, 503, 504])(
  'escrita com HTTP %i continua incerta e bloqueia nova escrita',
  async (status) => {
    await runCycle(pool, config, now);
    writeFault = { status, applied: false };

    expect(await correct('chave-0001')).toMatchObject({ status: 'uncertain' });
    expect(await correct('chave-0001')).toMatchObject({ status: 'uncertain' });
    expect(await correct('chave-0002')).toMatchObject({ reason: 'previous_outcome_unknown' });
    expect(writes).toBe(1);
  },
);

test('escrita com HTTP 503 depois do efeito é confirmada por leitura', async () => {
  await runCycle(pool, config, now);
  writeFault = { status: 503, applied: true };

  expect(await correct('chave-0001')).toMatchObject({
    status: 'applied',
    reason: 'confirmed_by_read',
  });
  expect(writes).toBe(1);
});

test.each([401, 403, 429])(
  'escrita recusada com HTTP %i falha sem nova tentativa',
  async (status) => {
    await runCycle(pool, config, now);
    writeFault = { status, applied: false };

    expect(await correct('chave-0001')).toMatchObject({
      status: 'failed',
      reason: 'write_rejected',
    });
    expect(await correct('chave-0001')).toMatchObject({ status: 'failed' });
    expect(writes).toBe(1);
  },
);
