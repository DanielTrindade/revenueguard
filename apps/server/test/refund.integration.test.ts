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

// Reembolso não refletido, do simulador ao painel. Todos os dados são simulados.

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
const now = new Date('2026-12-29T12:00:00Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
let pool: Pool;
let simulator: FastifyInstance;
let dataset: Dataset;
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

/** Pedido 1001, pago e com baixa pelo pagamento 900001, e nada além dele. */
beforeEach(async () => {
  await pool.query(
    `TRUNCATE source_events, orders, payments, sync_cursors, reconciliation_cases,
       reconciliation_runs, resolution_audit`,
  );
  const full = createDataset(now);
  dataset = { ...full, orders: full.orders.slice(0, 1), payments: full.payments.slice(0, 1) };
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

const theOrder = () => dataset.orders[0] as Dataset['orders'][number];
const thePayment = () => dataset.payments[0] as Dataset['payments'][number];
const cents = () => Math.round(thePayment().transaction_amount * 100);

/** O PSP simulado devolve o valor; a loja não muda. */
function refund(amount: number, minutes: number) {
  const payment = thePayment();
  payment.transaction_amount_refunded = amount / 100;
  if (amount === cents()) payment.status = 'refunded';
  payment.date_last_updated = at(minutes).toISOString();
}

/** A loja simulada registra um reembolso no pedido, sem mudar o status. */
function registerInStore(amount: number, minutes: number) {
  const order = theOrder();
  order.refunds = [{ id: 1, reason: '', total: (-amount / 100).toFixed(2) }];
  order.date_modified_gmt = at(minutes).toISOString().slice(0, 19);
}

/** Sem cursor, a coleta recebe tudo de novo, como numa entrega duplicada. */
async function collect(minutes: number) {
  await pool.query('DELETE FROM sync_cursors');
  return runCycle(pool, config, at(minutes));
}

const cases = async (status = 'open') => {
  const api = buildApi(pool);
  const response = await api.inject(`/cases?status=${status}`);
  await api.close();
  return response.json();
};
const caseCount = async () =>
  (await pool.query('SELECT count(*) AS n FROM reconciliation_cases')).rows[0].n;

test('divergência: abre um caso com as evidências e o valor devolvido', async () => {
  expect(await collect(0)).toMatchObject({ opened: 0 });
  refund(cents(), 10);
  expect(await collect(20)).toMatchObject({ opened: 1, inconclusive: [] });

  const { cases: found, underInvestigation } = await cases();
  expect(found).toMatchObject([
    {
      rule: 'refund_not_reflected',
      priority: 'high',
      paymentId: '900001',
      orderId: '1001',
      exposedCents: cents(),
      evidence: {
        payment: { id: '900001', status: 'refunded', refundedCents: cents() },
        order: { id: '1001', status: 'completed', refundedCents: 0 },
      },
    },
  ]);
  expect(underInvestigation).toEqual([{ currency: 'BRL', cents: cents() }]);
});

test('sem problema: o reembolso registrado no pedido não vira caso', async () => {
  refund(1_000, 10);
  registerInStore(1_000, 10);
  expect(await collect(20)).toMatchObject({ opened: 0, waiting: 0, inconclusive: [] });
  expect(await caseCount()).toBe(0);
});

test('encerra o caso quando a loja registra o reembolso, sem contá-lo como reconciliado', async () => {
  refund(1_000, 10);
  await collect(20);
  registerInStore(1_000, 25);
  expect(await collect(30)).toMatchObject({ opened: 0, resolved: 1 });
  const resolved = await cases('resolved');
  expect(resolved.cases).toMatchObject([{ resolution: 'refund_reflected', reconciledCents: null }]);
  expect(resolved.reconciled).toEqual([]);
  expect(resolved.underInvestigation).toEqual([]);
});

test('ambíguo: cobrança que não deu a baixa fica inconclusiva', async () => {
  theOrder().transaction_id = '555';
  refund(cents(), 10);
  expect(await collect(20)).toMatchObject({
    opened: 0,
    inconclusive: [{ paymentId: '900001', reason: 'refund_other_charge' }],
  });
  expect(await caseCount()).toBe(0);
});

test('duplicado: reentregar tudo não repete evento nem caso', async () => {
  refund(cents(), 10);
  dataset.payments.push(thePayment());
  dataset.orders.push(theOrder());
  await collect(20);
  const events = (await pool.query('SELECT id FROM source_events')).rowCount;
  expect(await collect(30)).toMatchObject({ opened: 0, resolved: 0 });
  expect((await pool.query('SELECT id FROM source_events')).rowCount).toBe(events);
  expect(await caseCount()).toBe(1);
});

test('fora de ordem: versões antigas do pagamento e do pedido não desfazem o resultado', async () => {
  const before = structuredClone(thePayment());
  const unregistered = structuredClone(theOrder());
  refund(1_000, 10);
  await collect(20);

  // A aprovação sem reembolso chega atrasada: o caso continua aberto.
  const refunded = structuredClone(thePayment());
  dataset.payments[0] = before;
  expect(await collect(30)).toMatchObject({ resolved: 0 });
  expect((await cases()).cases).toHaveLength(1);

  // Depois do registro na loja, a versão antiga do pedido não reabre o caso.
  dataset.payments[0] = refunded;
  registerInStore(1_000, 35);
  expect(await collect(40)).toMatchObject({ resolved: 1 });
  dataset.orders[0] = unregistered;
  expect(await collect(50)).toMatchObject({ opened: 0, resolved: 0 });
  expect(await caseCount()).toBe(1);
});

/** Outra cobrança aprovada do mesmo pedido, como num pagamento em duplicidade. */
function chargeAgain() {
  dataset.payments.push({ ...structuredClone(thePayment()), id: 900_900 });
}

test('a cobrança da baixa é devolvida e a outra segue paga: não abre caso', async () => {
  chargeAgain();
  refund(cents(), 10);
  expect(await collect(20)).toMatchObject({ opened: 0, inconclusive: [] });
  expect(await caseCount()).toBe(0);
});

/** A segunda cobrança devolve `amount` centavos. */
function refundSecond(amount: number, minutes: number) {
  const second = dataset.payments[1] as Dataset['payments'][number];
  second.transaction_amount_refunded = amount / 100;
  if (amount === cents()) second.status = 'refunded';
  second.date_last_updated = at(minutes).toISOString();
}

test('as duas cobranças devolvidas sem registro abrem um único caso, na da baixa', async () => {
  chargeAgain();
  refund(cents(), 10);
  refundSecond(cents(), 10);
  expect(await collect(20)).toMatchObject({
    opened: 1,
    inconclusive: [{ paymentId: '900900', reason: 'refund_other_charge' }],
  });
  expect((await cases()).cases).toMatchObject([{ paymentId: '900001', exposedCents: cents() }]);
});

test('o saldo da outra cobrança é descontado e fica na evidência', async () => {
  chargeAgain();
  refund(cents(), 10);
  refundSecond(1_000, 10);
  await collect(20);
  expect((await cases()).cases).toMatchObject([
    {
      paymentId: '900001',
      exposedCents: 1_000,
      evidence: { otherPaid: [{ id: '900900', cents: cents() - 1_000 }] },
    },
  ]);
});

test('registrar na loja o valor exposto encerra o caso, com a outra cobrança ainda paga', async () => {
  chargeAgain();
  refund(cents(), 10);
  refundSecond(4_000, 10);
  await collect(20);
  expect((await cases()).cases).toMatchObject([{ exposedCents: 4_000 }]);

  registerInStore(4_000, 25);
  expect(await collect(30)).toMatchObject({ opened: 0, resolved: 1 });
  expect((await cases()).underInvestigation).toEqual([]);
  expect((await cases('resolved')).cases).toMatchObject([{ resolution: 'other_charge_paid' }]);
});

test('a cobrança paga que chega depois do caso aberto o encerra', async () => {
  refund(cents(), 10);
  expect(await collect(20)).toMatchObject({ opened: 1 });

  chargeAgain();
  const second = dataset.payments[1] as Dataset['payments'][number];
  // `chargeAgain` copia a primeira, já devolvida: a que chega depois está paga.
  Object.assign(second, {
    status: 'approved',
    transaction_amount_refunded: 0,
    date_last_updated: at(25).toISOString(),
  });
  expect(await collect(30)).toMatchObject({ opened: 0, resolved: 1, inconclusive: [] });
  expect((await cases()).underInvestigation).toEqual([]);
  expect((await cases('resolved')).cases).toMatchObject([{ resolution: 'other_charge_paid' }]);
});

test('um novo reembolso atualiza valor, evidência e data do mesmo caso', async () => {
  refund(1_000, 10);
  await collect(20);
  refund(2_500, 30);
  expect(await collect(40)).toMatchObject({ opened: 0, resolved: 0 });
  expect((await cases()).cases).toMatchObject([
    {
      exposedCents: 2_500,
      occurredAt: at(30).toISOString(),
      evidence: { payment: { refundedCents: 2_500 } },
    },
  ]);
});

test('a evidência grava o valor usado quando o PSP só informa o status', async () => {
  thePayment().status = 'refunded';
  thePayment().date_last_updated = at(10).toISOString();
  await collect(20);
  expect((await cases()).cases).toMatchObject([
    { exposedCents: cents(), evidence: { payment: { refundedCents: cents() } } },
  ]);
});

test('a API recusa a correção do caso sem escrever na loja', async () => {
  refund(cents(), 10);
  await collect(20);
  const [item] = (await cases()).cases;
  // Mesmo que o PSP passe a responder sem o reembolso, a regra do caso barra a escrita.
  refund(0, 25);
  thePayment().status = 'approved';
  theOrder().status = 'pending';
  const api = buildApi(pool, { corrections: config });
  const response = await api.inject({
    method: 'POST',
    url: `/cases/${item.id}/corrections`,
    headers: { 'idempotency-key': 'chave-reembolso' },
    payload: { approvedBy: 'Ana' },
  });
  await api.close();
  expect(response.json().correction).toMatchObject({
    status: 'refused',
    reason: 'rule_without_correction',
  });
  expect(theOrder().status).toBe('pending');
});
