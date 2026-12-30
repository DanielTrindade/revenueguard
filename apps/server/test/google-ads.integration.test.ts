import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  buildSimulator,
  createDataset,
  type Dataset,
  GOOGLE_SIMULATED,
} from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import type { GoogleAdsConfig } from '../src/adapters/google-ads.ts';
import { googleSource, metaSource, runAdsCycle } from '../src/ads.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

// Dados simulados.
// Cada coleta grava 270 linhas: com a máquina ocupada, o limite padrão de 5 s não basta.
vi.setConfig({ testTimeout: 30_000 });
const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const testUrl = new URL(databaseUrl);
testUrl.pathname = `/${database}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let dataset: Dataset;
let simulator: FastifyInstance;
let config: GoogleAdsConfig;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  pool = createPool(testUrl.toString());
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
  const url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    url,
    tokenUrl: `${url}/token`,
    clientId: GOOGLE_SIMULATED.clientId,
    clientSecret: GOOGLE_SIMULATED.clientSecret,
    refreshToken: GOOGLE_SIMULATED.refreshToken,
    customerId: dataset.google.account.customerId,
    retryDelayMs: 1,
  };
});

afterEach(() => simulator.close());

const totals = async (platform = 'google') =>
  (
    await pool.query(
      `SELECT count(*)::int AS rows, sum(spend_cents)::int AS spend,
         sum(conversions)::float AS conversions
       FROM campaign_snapshots WHERE platform = $1`,
      [platform],
    )
  ).rows[0];
const events = async () =>
  (await pool.query("SELECT 1 FROM source_events WHERE source = 'google'")).rowCount;

test('grava na mesma tabela da Meta, sem uma coleta apagar a outra', async () => {
  const meta = metaSource({
    url: config.url,
    accessToken: 'SIMULADO-meta',
    accountId: dataset.meta.account.id,
  });
  await runAdsCycle(pool, meta, now);
  expect(await runAdsCycle(pool, googleSource(config), now)).toEqual({
    platform: 'google',
    snapshots: 270,
    since: '2026-09-24',
    until: '2026-12-29',
  });
  expect((await totals('meta')).rows).toBe(42);
  const { rows } = await pool.query(
    `SELECT DISTINCT account_id, currency, timezone, attribution_window, simulated
     FROM campaign_snapshots WHERE platform = 'google'`,
  );
  expect(rows).toEqual([
    {
      account_id: '1112223333',
      currency: 'BRL',
      timezone: 'America/Sao_Paulo',
      attribution_window: 'conversion_action',
      simulated: true,
    },
  ]);
});

test('repetição não duplica; revisão e sumiço atualizam o período', async () => {
  await runAdsCycle(pool, googleSource(config), now);
  const before = await totals();
  expect(await runAdsCycle(pool, googleSource(config), later(23))).toBeNull();
  await runAdsCycle(pool, googleSource(config), later(24));
  expect(await totals()).toEqual(before);
  expect(await events()).toBe(270);

  // Linhas do último dia, que continuam no período nas coletas seguintes.
  const [first, second] = dataset.google.rows.slice(-2);
  if (!first || !second) throw new Error('sem dados');
  first.costCents += 100;
  dataset.google.rows.pop();
  await runAdsCycle(pool, googleSource(config), later(48));
  expect(await totals()).toMatchObject({ rows: 269, spend: before.spend + 100 - second.costCents });
  expect(await events()).toBe(271);
});

// O dia 01/10 tem a janela de 90 dias aberta até o fim de 30/12.
test.each([
  ['no primeiro dia depois de fechada a janela', 2],
  ['no último dia da folga', 7],
])('o dia do clique é relido %s', async (_name, daysLater) => {
  await runAdsCycle(pool, googleSource(config), now);
  const click = dataset.google.rows.find((row) => row.day === '2026-10-01');
  if (!click) throw new Error('sem dados');
  click.conversions += 1;
  await runAdsCycle(pool, googleSource(config), later(24 * daysLater));
  const { rows } = await pool.query(
    `SELECT conversions::float AS conversions FROM campaign_snapshots
     WHERE platform = 'google' AND campaign_id = $1 AND day = $2`,
    [click.campaignId, click.day],
  );
  expect(rows).toEqual([{ conversions: click.conversions }]);
});

test('falha na coleta preserva o que já estava gravado', async () => {
  await runAdsCycle(pool, googleSource(config), now);
  const before = await totals();
  await expect(
    runAdsCycle(pool, googleSource({ ...config, refreshToken: 'errado' }), later(24)),
  ).rejects.toThrow('invalid_grant');
  expect(await totals()).toEqual(before);
});

const work = (env: Record<string, string>) =>
  promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../src/worker.ts', import.meta.url)), '--once'],
    {
      env: {
        DATABASE_URL: testUrl.toString(),
        WOOCOMMERCE_URL: config.url,
        WOOCOMMERCE_CONSUMER_KEY: 'ck',
        WOOCOMMERCE_CONSUMER_SECRET: 'cs',
        MERCADO_PAGO_URL: config.url,
        MERCADO_PAGO_ACCESS_TOKEN: 'token',
        GOOGLE_ADS_API_URL: config.url,
        GOOGLE_OAUTH_TOKEN_URL: config.tokenUrl,
        GOOGLE_CLIENT_ID: config.clientId,
        GOOGLE_CLIENT_SECRET: config.clientSecret,
        GOOGLE_REFRESH_TOKEN: config.refreshToken,
        GOOGLE_ADS_CUSTOMER_ID: '111-222-3333',
        ...env,
      },
    },
  )
    .then((run) => ({ ...run, code: 0 }))
    .catch((error: { code: number; stdout: string; stderr: string }) => error);

test('o worker coleta o Google mesmo com a Meta falhando', async () => {
  const run = await work({
    META_API_URL: config.url,
    META_ACCESS_TOKEN: 'errado',
    META_AD_ACCOUNT_ID: dataset.meta.account.id,
  });
  expect(run.code).toBe(1);
  expect(run.stderr).toContain('código 190');
  expect(run.stdout).toContain('"platform":"google"');
});

test.each([
  ['sem segredo', { GOOGLE_CLIENT_SECRET: '' }, 'GOOGLE_CLIENT_SECRET'],
  ['com conta inválida', { GOOGLE_ADS_CUSTOMER_ID: 'SEGREDO' }, 'numérico'],
  ['com token recusado', { GOOGLE_REFRESH_TOKEN: 'SEGREDO' }, 'invalid_grant'],
])('Google %s: o worker registra o erro e concilia mesmo assim', async (_name, env, message) => {
  const run = await work(env);
  expect(run.code).toBe(1);
  expect(run.stderr).toContain(message);
  expect(run.stdout + run.stderr).not.toMatch(/SEGREDO|SIMULADO-google/);
  expect(JSON.parse(run.stdout)).toHaveProperty('inconclusive');
});
