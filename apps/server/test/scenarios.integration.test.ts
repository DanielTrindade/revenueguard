import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { buildSimulator, createDataset, type Dataset } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApi } from '../src/app.ts';
import { type CycleConfig, runCycle } from '../src/cycle.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';
import { type RunSummary, reconcile } from '../src/reconcile.ts';
import { type Label, NOW, type Outcome, ROUND_MINUTES, SCENARIOS } from './scenarios.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
const { google, meta } = createDataset(NOW);
const dataset: Dataset = { google, meta, orders: [], payments: [], expected: [] };
const charges = SCENARIOS.flatMap(({ name, charges }) =>
  charges.map((charge) => ({ name, ...charge })),
);
let pool: Pool;
let simulator: FastifyInstance;
let config: CycleConfig;
let last: RunSummary;

/** Troca no simulador os registros que mudaram, mantendo as duplicatas da própria rodada. */
function replace<T extends { id: number }>(current: T[], changes: T[] = []): T[] {
  const changed = new Set(changes.map(({ id }) => id));
  return [...current.filter(({ id }) => !changed.has(id)), ...changes];
}

/** Sem cursor, a coleta recebe tudo de novo, inclusive versões antigas: o pior caso de reentrega. */
async function collectEverything(minutes: number): Promise<RunSummary> {
  await pool.query('DELETE FROM sync_cursors');
  const summary = await runCycle(pool, config, new Date(NOW.getTime() + minutes * 60_000));
  if (!summary) throw new Error('outro ciclo estava em andamento');
  return summary;
}

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  pool = createPool(url.toString());
  await migrate(pool);

  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const source = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    woocommerce: { url: source, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url: source, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };

  for (const [round, minutes] of ROUND_MINUTES.entries()) {
    for (const scenario of SCENARIOS) {
      dataset.orders = replace(dataset.orders, scenario.rounds[round]?.orders);
      dataset.payments = replace(dataset.payments, scenario.rounds[round]?.payments);
    }
    last = await collectEverything(minutes);
  }
});

afterAll(async () => {
  await simulator?.close();
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.end();
});

type CaseRow = {
  payment_external_id: string;
  status: string;
  priority: string;
  exposed_cents: number;
  resolution: string | null;
};
const allCases = async () =>
  (await pool.query<CaseRow>('SELECT * FROM reconciliation_cases ORDER BY id')).rows;

test('o conjunto tem de 20 a 30 cenários, um por situação, sem IDs repetidos entre eles', () => {
  expect(SCENARIOS.length).toBeGreaterThanOrEqual(20);
  expect(SCENARIOS.length).toBeLessThanOrEqual(30);
  expect(new Set(SCENARIOS.map(({ name }) => name)).size).toBe(SCENARIOS.length);
  expect(new Set(charges.map(({ paymentId }) => paymentId)).size).toBe(charges.length);
  for (const scenario of SCENARIOS) expect(scenario.rounds).toHaveLength(ROUND_MINUTES.length);
});

test('cada cobrança termina como o cenário espera', async () => {
  const cases = await allCases();
  const observed = (paymentId: number): Outcome => {
    const id = String(paymentId);
    const found = cases.find((row) => row.payment_external_id === id);
    if (found?.status === 'open') {
      return {
        case: 'open',
        priority: found.priority as 'critical' | 'high',
        cents: found.exposed_cents,
      };
    }
    if (found) return { case: 'resolved', resolution: found.resolution as 'order_settled' };
    const reason = last.inconclusive.find((item) => item.paymentId === id)?.reason;
    return reason ? { case: 'none', inconclusive: reason as 'amount_mismatch' } : { case: 'none' };
  };

  // Um pagamento que a coleta perdesse também apareceria como "sem caso".
  const { rows } = await pool.query<{ external_id: string }>('SELECT external_id FROM payments');
  expect(rows.map((row) => Number(row.external_id)).sort()).toEqual(
    charges.map(({ paymentId }) => paymentId).sort(),
  );
  expect(
    charges.map(({ name, paymentId }) => ({ name, paymentId, outcome: observed(paymentId) })),
  ).toEqual(
    charges.map(({ name, paymentId, expected }) => ({
      name,
      paymentId,
      outcome: 'waiting' in expected ? { case: 'none' } : expected,
    })),
  );
});

test('quem está em espera são as cobranças que o cenário espera', async () => {
  // O resumo do ciclo só conta os pagamentos em espera, sem dizer quais são. Com o total certo,
  // conciliar apenas as esperadas e obter o mesmo número identifica cada uma.
  const waiting = charges.filter(({ expected }) => 'waiting' in expected);
  expect(waiting.map(({ paymentId }) => paymentId)).toEqual([800_033]);
  expect(last.waiting).toBe(waiting.length);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM reconciliation_cases');
    await client.query('DELETE FROM payments WHERE external_id <> ALL($1)', [
      waiting.map(({ paymentId }) => String(paymentId)),
    ]);
    const isolated = await reconcile(client, {
      now: new Date(NOW.getTime() + (ROUND_MINUTES.at(-1) as number) * 60_000),
      toleranceMs: config.toleranceMs,
    });
    expect(isolated.waiting).toBe(waiting.length);
  } finally {
    // Nada disso fica no banco: os demais testes leem o resultado das três rodadas.
    await client.query('ROLLBACK');
    client.release();
  }
});

test('duplicatas são descartadas e versões antigas chegam de fato ao ledger', async () => {
  const versions = async (source: string, id: number) =>
    (
      await pool.query('SELECT 1 FROM source_events WHERE source = $1 AND external_id = $2', [
        source,
        String(id),
      ])
    ).rowCount;

  expect(await versions('woocommerce', 2010)).toBe(1);
  expect(await versions('mercado_pago', 800_010)).toBe(1);
  // Sem isto, os cenários fora de ordem poderiam passar sem que a versão antiga fosse coletada.
  expect(await versions('mercado_pago', 800_011)).toBe(2);
  expect(await versions('woocommerce', 2023)).toBe(2);
  expect(await versions('mercado_pago', 800_027)).toBe(2);
  expect(await versions('woocommerce', 2014)).toBe(2);
});

test('mede precisão e cobertura sem os ambíguos', async () => {
  const alerted = new Set((await allCases()).map((row) => Number(row.payment_external_id)));
  const labelled = (label: Label) => charges.filter((charge) => charge.label === label);
  const alerts = (label: Label) => labelled(label).filter((c) => alerted.has(c.paymentId));

  const truePositives = alerts('divergent').length;
  const metrics = {
    // Dos alertas em cobranças não ambíguas, quantos eram divergências reais.
    precision: [truePositives, truePositives + alerts('clean').length],
    // Das divergências reais conhecidas, quantas geraram alerta.
    coverage: [truePositives, labelled('divergent').length],
    ambiguous: [alerts('ambiguous').length, labelled('ambiguous').length],
  };

  // Números publicados em `docs/cenarios.md`; mudou a regra ou o conjunto, atualize os dois.
  expect(metrics).toEqual({ precision: [13, 13], coverage: [13, 15], ambiguous: [0, 6] });
  expect(
    labelled('divergent')
      .filter((charge) => !alerted.has(charge.paymentId))
      .map((charge) => charge.paymentId),
  ).toEqual([800_014, 800_015]);
  expect(alerts('clean')).toEqual([]);
});

test('soma no valor sob investigação só os casos abertos', async () => {
  const api = buildApi(pool);
  const { underInvestigation } = (await api.inject('/cases?status=open')).json();
  await api.close();
  const cents = charges.reduce(
    (sum, { expected }) => sum + (expected.case === 'open' ? expected.cents : 0),
    0,
  );
  expect(underInvestigation).toEqual([{ currency: 'BRL', cents }]);
});

test('repetir o ciclo não duplica nem altera nenhum efeito', async () => {
  const state = async () => ({
    cases: await allCases(),
    events: (await pool.query('SELECT * FROM source_events ORDER BY id')).rows,
    orders: (await pool.query('SELECT * FROM orders ORDER BY external_id')).rows,
    payments: (await pool.query('SELECT * FROM payments ORDER BY external_id')).rows,
  });
  const before = await state();
  // Cada cobrança alertada tem um único caso, mesmo após três rodadas.
  const paymentIds = before.cases.map((row) => row.payment_external_id);
  expect(new Set(paymentIds).size).toBe(paymentIds.length);

  // Primeiro reentregando tudo, depois com o cursor normal. O horário é o da última rodada: se o
  // relógio avançasse, o pagamento em espera venceria a tolerância, um efeito novo e legítimo.
  const minutes = ROUND_MINUTES.at(-1) as number;
  const again = [
    await collectEverything(minutes),
    await runCycle(pool, config, new Date(NOW.getTime() + minutes * 60_000)),
  ];

  for (const summary of again) expect(summary).toEqual({ ...last, opened: 0, resolved: 0 });
  expect(await state()).toEqual(before);
});
