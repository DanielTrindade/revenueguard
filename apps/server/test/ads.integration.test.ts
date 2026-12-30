import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildSimulator, createDataset, type Dataset, decimal } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import type { MetaConfig } from '../src/adapters/meta.ts';
import { metaSource, runAdsCycle } from '../src/ads.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';
import { toCents } from '../src/domain/money.ts';

// Dados simulados.
const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let config: MetaConfig;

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
  await pool.query(`TRUNCATE source_events, sync_cursors, campaign_snapshots, orders, payments,
       reconciliation_cases, reconciliation_runs`);
  dataset = createDataset(now);
  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  config = {
    url: `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`,
    accessToken: 'SIMULADO-meta',
    accountId: dataset.meta.account.id,
    retryDelayMs: 1,
  };
});

afterEach(() => simulator.close());

const totals = async () =>
  (
    await pool.query(
      `SELECT count(*)::int AS rows, sum(spend_cents)::int AS spend FROM campaign_snapshots`,
    )
  ).rows[0];
const events = async () => (await pool.query('SELECT 1 FROM source_events')).rowCount;

test('grava um registro por campanha e dia, com moeda, janela e marca de simulado', async () => {
  expect(await runAdsCycle(pool, metaSource(config), now)).toEqual({
    platform: 'meta',
    snapshots: 42,
    since: '2026-11-30',
    until: '2026-12-29',
  });
  const { rows } = await pool.query(
    `SELECT DISTINCT platform, account_id, currency, timezone, attribution_window, simulated
     FROM campaign_snapshots`,
  );
  expect(rows).toEqual([
    {
      platform: 'meta',
      account_id: '999000111',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      attribution_window: '7d_click',
      simulated: true,
    },
  ]);
});

test('só recoleta depois de um dia', async () => {
  await runAdsCycle(pool, metaSource(config), now);
  expect(await runAdsCycle(pool, metaSource(config), later(23))).toBeNull();
  expect(await runAdsCycle(pool, metaSource(config), later(24))).not.toBeNull();
});

// O período é apagado e regravado: se o evento repetido fosse ignorado, a tabela ficaria vazia.
test('recoletar os mesmos dias regrava todas as linhas, sem duplicar eventos', async () => {
  await runAdsCycle(pool, metaSource(config), now);
  const before = await totals();
  expect(before.rows).toBe(42);
  await runAdsCycle(pool, metaSource(config), later(24));
  expect(await totals()).toEqual(before);
  const { rowCount } = await pool.query(
    'SELECT 1 FROM campaign_snapshots WHERE collected_at = $1',
    [later(24)],
  );
  expect(rowCount).toBe(42);
  expect(await events()).toBe(42);
});

test('uma revisão da plataforma atualiza a linha e fica no ledger', async () => {
  await runAdsCycle(pool, metaSource(config), now);
  const before = await totals();
  const [first, second] = dataset.meta.insights;
  if (!first || !second) throw new Error('sem dados');
  first.spend = decimal(toCents(first.spend) + 100);
  // A segunda some: a plataforma deixou de informar aquela campanha no dia.
  dataset.meta.insights.splice(1, 1);
  await runAdsCycle(pool, metaSource(config), later(24));
  expect(await totals()).toEqual({
    rows: 41,
    spend: before.spend + 100 - toCents(second.spend),
  });
  expect(await events()).toBe(43);
});

test('falha na coleta preserva o que já estava gravado e permite repetir', async () => {
  await runAdsCycle(pool, metaSource(config), now);
  const before = await totals();
  await expect(
    runAdsCycle(pool, metaSource({ ...config, accessToken: 'errado' }), later(24)),
  ).rejects.toThrow('código 190');
  expect(await totals()).toEqual(before);
  expect(await runAdsCycle(pool, metaSource(config), later(25))).not.toBeNull();
});

test.each([
  ['sem token', { META_AD_ACCOUNT_ID: '999000111' }, 'META_ACCESS_TOKEN'],
  ['sem conta', { META_ACCESS_TOKEN: 'x' }, 'META_AD_ACCOUNT_ID'],
  ['com conta inválida', { META_ACCESS_TOKEN: 'x', META_AD_ACCOUNT_ID: 'abc' }, 'numérico'],
])('Meta %s: o worker registra o erro e concilia mesmo assim', async (_name, env, message) => {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const run = await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../src/worker.ts', import.meta.url)), '--once'],
    {
      env: {
        DATABASE_URL: url.toString(),
        WOOCOMMERCE_URL: config.url,
        WOOCOMMERCE_CONSUMER_KEY: 'ck',
        WOOCOMMERCE_CONSUMER_SECRET: 'cs',
        MERCADO_PAGO_URL: config.url,
        MERCADO_PAGO_ACCESS_TOKEN: 'token',
        META_API_URL: config.url,
        ...env,
      },
    },
  ).catch((error: { code: number; stdout: string; stderr: string }) => error);
  expect(run).toMatchObject({ code: 1 });
  expect(JSON.parse(run.stderr)).toMatchObject({ ads: 'disabled' });
  expect(run.stderr).toContain(message);
  expect(JSON.parse(run.stdout)).toHaveProperty('inconclusive');
  expect((await pool.query('SELECT 1 FROM reconciliation_runs')).rowCount).toBeGreaterThan(0);
});

test('o worker não grava no log um token com quebra de linha', async () => {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const run = await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../src/worker.ts', import.meta.url)), '--once'],
    {
      env: {
        DATABASE_URL: url.toString(),
        WOOCOMMERCE_URL: config.url,
        WOOCOMMERCE_CONSUMER_KEY: 'ck',
        WOOCOMMERCE_CONSUMER_SECRET: 'cs',
        MERCADO_PAGO_URL: config.url,
        MERCADO_PAGO_ACCESS_TOKEN: 'token',
        META_API_URL: config.url,
        META_ACCESS_TOKEN: 'FICTICIO\nSEGREDO',
        META_AD_ACCOUNT_ID: config.accountId,
      },
    },
  ).catch((error: { code: number; stdout: string; stderr: string }) => error);
  expect(run).toMatchObject({ code: 1 });
  expect(run.stderr).toContain('credencial com caracteres inválidos');
  expect(run.stdout + run.stderr).not.toMatch(/FICTICIO|SEGREDO/);
});

test('o banco recusa a mesma campanha duas vezes no mesmo dia', async () => {
  await runAdsCycle(pool, metaSource(config), now);
  await expect(
    pool.query('INSERT INTO campaign_snapshots SELECT * FROM campaign_snapshots LIMIT 1'),
  ).rejects.toMatchObject({ code: '23505' });
});
