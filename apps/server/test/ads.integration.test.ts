import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { buildSimulator, createDataset, type Dataset } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import type { MetaConfig } from '../src/adapters/meta.ts';
import { runAdsCycle } from '../src/ads.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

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
  await pool.query('TRUNCATE source_events, sync_cursors, campaign_snapshots');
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
  expect(await runAdsCycle(pool, config, now)).toEqual({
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
  await runAdsCycle(pool, config, now);
  expect(await runAdsCycle(pool, config, later(23))).toBeNull();
  expect(await runAdsCycle(pool, config, later(24))).not.toBeNull();
});

test('recoletar os mesmos dias não duplica linhas nem eventos', async () => {
  await runAdsCycle(pool, config, now);
  const before = await totals();
  await runAdsCycle(pool, config, later(24));
  expect(await totals()).toEqual(before);
  expect(await events()).toBe(42);
});

test('uma revisão da plataforma atualiza a linha e fica no ledger', async () => {
  await runAdsCycle(pool, config, now);
  const before = await totals();
  const [first, second] = dataset.meta.insights;
  if (!first || !second) throw new Error('sem dados');
  first.spend = (Number(first.spend) + 1).toFixed(2);
  // A segunda some: a plataforma deixou de informar aquela campanha no dia.
  dataset.meta.insights.splice(1, 1);
  await runAdsCycle(pool, config, later(24));
  expect(await totals()).toEqual({
    rows: 41,
    spend: before.spend + 100 - Math.round(Number(second.spend) * 100),
  });
  expect(await events()).toBe(43);
});

test('falha na coleta preserva o que já estava gravado e permite repetir', async () => {
  await runAdsCycle(pool, config, now);
  const before = await totals();
  await expect(runAdsCycle(pool, { ...config, accessToken: 'errado' }, later(24))).rejects.toThrow(
    'código 190',
  );
  expect(await totals()).toEqual(before);
  expect(await runAdsCycle(pool, config, later(25))).not.toBeNull();
});

test('o banco recusa a mesma campanha duas vezes no mesmo dia', async () => {
  await runAdsCycle(pool, config, now);
  await expect(
    pool.query('INSERT INTO campaign_snapshots SELECT * FROM campaign_snapshots LIMIT 1'),
  ).rejects.toMatchObject({ code: '23505' });
});
