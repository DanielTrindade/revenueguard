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
/** Nada escuta na porta 1: a conexão é recusada. */
const DOWN = 'http://127.0.0.1:1';

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let url: string;
let config: CycleConfig;

/** Status que a fonte passa a responder nos caminhos que começam por `path`. */
let fault: { path: string; status: number; times: number } | undefined;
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
    if (fault && fault.times > 0 && request.url.startsWith(fault.path)) {
      fault.times--;
      return reply.code(fault.status).send({});
    }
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

const google = (base = url) =>
  googleSource({
    url: base,
    tokenUrl: `${base}/token`,
    ...GOOGLE_SIMULATED,
    customerId: dataset.google.account.customerId,
    retryDelayMs: 1,
  });
const meta = (base = url) =>
  metaSource({
    url: base,
    accessToken: 'SIMULADO-meta',
    accountId: dataset.meta.account.id,
    retryDelayMs: 1,
  });

type Source = {
  name: string;
  /** Caminho em que a falha é injetada. */
  path: string;
  collect: (at: Date, base?: string) => Promise<unknown>;
};
const SOURCES: Source[] = [
  {
    name: 'WooCommerce',
    path: '/wp-json/wc/v3/orders',
    collect: (at, base = url) =>
      runCycle(pool, { ...config, woocommerce: { ...config.woocommerce, url: base } }, at),
  },
  {
    name: 'Mercado Pago',
    path: '/v1/payments/search',
    collect: (at, base = url) =>
      runCycle(pool, { ...config, mercadoPago: { ...config.mercadoPago, url: base } }, at),
  },
  { name: 'Meta', path: '/v27.0/', collect: (at, base) => runAdsCycle(pool, meta(base), at) },
  {
    name: 'Google (token)',
    path: '/token',
    collect: (at, base) => runAdsCycle(pool, google(base), at),
  },
  {
    name: 'Google (consulta)',
    path: '/v26/',
    collect: (at, base) => runAdsCycle(pool, google(base), at),
  },
];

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
    await source.collect(now);
    const before = await state();
    received = [];
    fault = { path: source.path, status, times: Number.POSITIVE_INFINITY };

    // O token do Google explica o 401 com texto próprio, sem o número.
    const reason =
      source.path === '/token' && status === 401 ? 'cliente OAuth recusado' : `HTTP ${status}`;
    expect(await failure(source.collect(nextDay))).toContain(reason);
    expect(received.filter((request) => request.startsWith(source.path))).toHaveLength(calls);
    expect(await state()).toEqual(before);

    fault = undefined;
    expect(await source.collect(nextDay)).not.toBeNull();
  },
);

test.each(SOURCES.filter(({ path }) => path !== '/v26/'))(
  '$name fora do ar: nada gravado, e a coleta seguinte funciona',
  async (source) => {
    await source.collect(now);
    const before = await state();

    expect(await failure(source.collect(nextDay, DOWN))).toContain('após 4 tentativas');
    expect(await state()).toEqual(before);
    expect(await source.collect(nextDay)).not.toBeNull();
  },
);

test.each(SOURCES)('$name: um 429 passageiro não faz a coleta falhar', async (source) => {
  fault = { path: source.path, status: 429, times: 1 };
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
  'escrita com HTTP %i não se repete, e só a releitura a conclui',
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
