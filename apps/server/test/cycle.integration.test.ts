import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { buildSimulator, createDataset, type Dataset } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { buildApi } from '../src/app.ts';
import { type CycleConfig, runCycle } from '../src/cycle.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

// Banco descartável: os testes nunca tocam nos dados de desenvolvimento.
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let config: CycleConfig;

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
    'TRUNCATE source_events, orders, payments, sync_cursors, reconciliation_cases, reconciliation_runs',
  );
  dataset = createDataset(now);
  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    woocommerce: { url, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };
});

afterEach(() => simulator.close());

const casesWith = async (status: string) => {
  const api = buildApi(pool);
  const response = await api.inject(`/cases?status=${status}`);
  await api.close();
  return response.json();
};
const count = async (table: string) =>
  (await pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n;

function changeOrder(id: number, status: string, at: Date) {
  const order = dataset.orders.find((candidate) => candidate.id === id);
  if (!order) throw new Error(`Pedido ${id} não existe`);
  order.status = status;
  order.date_modified_gmt = at.toISOString().slice(0, 19);
}

test('encontra exatamente os casos do gabarito, o cancelado primeiro', async () => {
  const summary = await runCycle(pool, config, now);
  expect(summary).toEqual({
    opened: 3,
    resolved: 0,
    waiting: 0,
    inconclusive: [{ paymentId: '900500', reason: 'no_order_reference' }],
  });

  const { cases, underInvestigation } = await casesWith('open');
  const found = cases.map((c: { paymentId: string }) => Number(c.paymentId)).sort();
  expect(found).toEqual(dataset.expected.map((item) => item.paymentId).sort());
  expect(cases[0]).toMatchObject({ orderId: '1047', priority: 'critical', exposedCents: 54_900 });
  expect(underInvestigation).toEqual([{ currency: 'BRL', cents: 120_000 }]);
});

test('repetir o ciclo não duplica eventos nem casos', async () => {
  await runCycle(pool, config, now);
  const events = await count('source_events');
  // Sem cursor, a segunda coleta recebe tudo de novo, como numa entrega duplicada.
  await pool.query('DELETE FROM sync_cursors');
  expect(await runCycle(pool, config, later(3))).toMatchObject({ opened: 0, resolved: 0 });
  expect(await count('source_events')).toBe(events);
  expect(await count('reconciliation_cases')).toBe(3);
});

test('encerra o caso quando a loja dá baixa', async () => {
  await runCycle(pool, config, now);
  changeOrder(1018, 'processing', later(2));
  expect(await runCycle(pool, config, later(3))).toMatchObject({ opened: 0, resolved: 1 });
  expect((await casesWith('resolved')).cases).toMatchObject([
    { orderId: '1018', resolution: 'order_settled' },
  ]);
  expect((await casesWith('open')).underInvestigation).toEqual([
    { currency: 'BRL', cents: 81_010 },
  ]);
});

test('sobe a prioridade no mesmo caso quando o pedido pago é cancelado', async () => {
  await runCycle(pool, config, now);
  changeOrder(1018, 'cancelled', later(2));
  expect(await runCycle(pool, config, later(3))).toMatchObject({ opened: 0 });
  const { cases } = await casesWith('open');
  expect(cases.find((c: { orderId: string }) => c.orderId === '1018').priority).toBe('critical');
  expect(cases).toHaveLength(3);
});

test('evento atrasado não sobrescreve um estado mais novo', async () => {
  changeOrder(1018, 'processing', later(-1));
  await runCycle(pool, config, now);
  changeOrder(1018, 'pending', later(-5));
  await runCycle(pool, config, later(3));
  const { rows } = await pool.query("SELECT status FROM orders WHERE external_id = '1018'");
  expect(rows[0].status).toBe('processing');
  expect((await casesWith('open')).cases).toHaveLength(2);
});

test('não reabre um caso marcado como falso positivo', async () => {
  await runCycle(pool, config, now);
  await pool.query("UPDATE reconciliation_cases SET status = 'false_positive'");
  expect(await runCycle(pool, config, later(3))).toMatchObject({ opened: 0 });
  expect((await casesWith('open')).cases).toHaveLength(0);
});

test('se uma fonte falha, não concilia com dados parciais', async () => {
  const broken = { ...config, woocommerce: { ...config.woocommerce, consumerSecret: 'errado' } };
  await expect(runCycle(pool, broken, now)).rejects.toThrow('HTTP 401');
  expect(await count('payments')).toBe(0);
  expect(await count('reconciliation_cases')).toBe(0);
  // A trava foi liberada: o ciclo seguinte funciona.
  expect(await runCycle(pool, config, later(3))).toMatchObject({ opened: 3 });
});

test('dois ciclos simultâneos não se sobrepõem', async () => {
  const results = await Promise.all([runCycle(pool, config, now), runCycle(pool, config, now)]);
  expect(results.filter((result) => result === null)).toHaveLength(1);
  expect(await count('reconciliation_cases')).toBe(3);
});
