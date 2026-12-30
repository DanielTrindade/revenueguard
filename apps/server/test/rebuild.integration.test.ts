import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { OrderWithTransaction } from '../src/adapters/woocommerce.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool, transaction } from '../src/db/pool.ts';
import { LedgerGapError, rebuild } from '../src/db/rebuild.ts';
import type { Payment } from '../src/domain/types.ts';
import { ingestOrder, ingestPayment } from '../src/ingest.ts';
import { reconcile } from '../src/reconcile.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const at = (minute: number) => new Date(Date.UTC(2026, 11, 29, 12, minute));

// Banco descartável: os testes nunca tocam nos dados de desenvolvimento.
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
let pool: Pool;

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
       reconciliation_runs, resolution_audit RESTART IDENTITY`,
  );
});

// Dados simulados.
const order = (
  status: string,
  minute: number,
  transactionId = '',
  externalId = '1018',
): OrderWithTransaction => ({
  externalId,
  status,
  currency: 'BRL',
  totalCents: 38_990,
  updatedAt: at(minute),
  transactionId,
});

const payment = (status: string, minute: number): Payment => ({
  externalId: '900018',
  status,
  orderExternalId: '1018',
  currency: 'BRL',
  amountCents: 38_990,
  refundedCents: 0,
  method: 'pix',
  approvedAt: status === 'approved' ? at(1) : null,
  updatedAt: at(minute),
});

type Event = { order: OrderWithTransaction } | { payment: Payment };

async function ingest(...events: Event[]) {
  const client = await pool.connect();
  try {
    await transaction(client, async () => {
      for (const event of events) {
        if ('order' in event) await ingestOrder(client, event.order);
        else await ingestPayment(client, event.payment);
      }
    });
  } finally {
    client.release();
  }
}

const rows = async (table: string, key = 'id') =>
  (await pool.query(`SELECT * FROM ${table} ORDER BY ${key}`)).rows;
const state = async () => ({
  orders: await rows('orders', 'external_id'),
  payments: await rows('payments', 'external_id'),
});
/** Tudo o que a reconstrução não pode tocar. */
const untouchable = async () => ({
  events: await rows('source_events'),
  cases: await rows('reconciliation_cases'),
  audit: await rows('resolution_audit'),
  runs: await rows('reconciliation_runs'),
  cursors: await rows('sync_cursors', 'source'),
});
/** A versão física de cada linha: muda em qualquer escrita, mesmo sem mudar valores. */
const versions = async () =>
  (
    await pool.query(
      `SELECT external_id, xmin::text FROM orders
       UNION ALL SELECT external_id, xmin::text FROM payments ORDER BY 1`,
    )
  ).rows;

const history: Event[] = [
  { payment: payment('pending', 0) },
  { order: order('pending', 0) },
  { payment: payment('approved', 1) },
  { order: order('processing', 2, '900018') },
  { order: order('pending', 0, '', '1019') },
];

test('reconstrói do zero o mesmo estado produzido pela ingestão', async () => {
  await ingest(...history);
  const expected = await state();
  // Nenhum caso referencia as linhas, então dá para partir de tabelas vazias.
  await pool.query('TRUNCATE orders, payments CASCADE');

  expect(await rebuild(pool)).toEqual({
    orders: { total: 2, changed: 2 },
    payments: { total: 1, changed: 1 },
  });
  expect(await state()).toEqual(expected);
});

test('corrige linhas alteradas, inclusive com data mais nova que a do ledger', async () => {
  await ingest(...history);
  const expected = await state();
  await pool.query(
    "UPDATE orders SET status = 'x', total_cents = 1, transaction_id = 'x', source_updated_at = $1",
    [at(59)],
  );
  await pool.query(
    `UPDATE payments SET status = 'x', order_external_id = NULL, currency = 'USD', amount_cents = 1,
       refunded_cents = 1, method = 'x', approved_at = NULL`,
  );

  expect(await rebuild(pool)).toMatchObject({ orders: { changed: 2 }, payments: { changed: 1 } });
  expect(await state()).toEqual(expected);
});

test.each([
  ['fora de ordem', [...history].reverse()],
  ['duplicados', [...history, ...history]],
  ['duplicados e fora de ordem', [...history.slice(2), ...[...history].reverse()]],
])('eventos %s não mudam o resultado', async (_, events) => {
  await ingest(...history);
  const expected = await state();
  // Valores absolutos: comparar só com a referência não pegaria um erro presente nas duas.
  expect(expected.orders).toMatchObject([
    { external_id: '1018', status: 'processing' },
    { external_id: '1019', status: 'pending' },
  ]);
  expect(expected.payments).toMatchObject([{ external_id: '900018', status: 'approved' }]);
  await pool.query('TRUNCATE source_events, orders, payments CASCADE');

  await ingest(...events);
  expect(await state()).toEqual(expected);
  await rebuild(pool);
  expect(await state()).toEqual(expected);
});

test('com a mesma data na origem, reentregar o anterior não desfaz o que chegou depois', async () => {
  const first = order('on-hold', 2);
  await ingest({ order: first }, { order: order('processing', 2) }, { order: first });
  const expected = await state();
  expect(expected.orders).toMatchObject([{ status: 'processing' }]);

  await rebuild(pool);
  expect(await state()).toEqual(expected);
});

test('o mesmo vale para pagamento reentregue com a mesma data na origem', async () => {
  const first = payment('in_mediation', 2);
  await ingest({ payment: first }, { payment: payment('approved', 2) }, { payment: first });
  const expected = await state();
  expect(expected.payments).toMatchObject([{ status: 'approved' }]);

  await rebuild(pool);
  expect(await state()).toEqual(expected);
});

test('aceita evento de pedido anterior à coluna de transação', async () => {
  await ingest({ order: order('pending', 0) });
  const expected = await state();
  await pool.query("UPDATE source_events SET payload = payload - 'transactionId'");

  expect(await rebuild(pool)).toMatchObject({ orders: { changed: 0 } });
  expect(await state()).toEqual(expected);
});

test('rodar duas vezes não altera nada nem apaga casos ou auditoria', async () => {
  await ingest({ payment: payment('approved', 1) }, { order: order('pending', 0) });
  const client = await pool.connect();
  await reconcile(client, { now: at(30), toleranceMs: 60_000 }).finally(() => client.release());
  await pool.query(
    `INSERT INTO resolution_audit (case_id, order_external_id, idempotency_key, approved_by,
       operation, status)
     VALUES (1, '1018', 'chave-1', 'Pessoa Simulada', 'mark_order_paid', 'applied')`,
  );
  await pool.query("INSERT INTO sync_cursors (source, synced_until) VALUES ('woocommerce', now())");
  // Há o que corrigir, com um caso apontando para a linha.
  await pool.query("UPDATE orders SET status = 'processing'");
  const preserved = await untouchable();
  expect(preserved.cases).toHaveLength(1);

  expect(await rebuild(pool)).toMatchObject({ orders: { changed: 1 } });
  const first = { state: await state(), versions: await versions() };

  expect(await rebuild(pool)).toEqual({
    orders: { total: 1, changed: 0 },
    payments: { total: 1, changed: 0 },
  });
  expect({ state: await state(), versions: await versions() }).toEqual(first);
  expect(await untouchable()).toEqual(preserved);
});

test('com linha sem evento no ledger, falha sem alterar nada', async () => {
  await ingest(...history);
  await pool.query("UPDATE orders SET status = 'x'");
  await pool.query("DELETE FROM source_events WHERE source = 'mercado_pago'");
  const before = await state();

  await expect(rebuild(pool)).rejects.toThrow(LedgerGapError);
  expect(await state()).toEqual(before);
});

test('espera o ciclo de coleta em andamento terminar', async () => {
  await ingest(...history);
  const cycle = await pool.connect();
  try {
    await cycle.query("SELECT pg_advisory_lock(hashtext('revenueguard:cycle'))");
    let done = false;
    const running = rebuild(pool).then(() => {
      done = true;
    });
    await expect
      .poll(async () => {
        const { rowCount } = await cycle.query(
          `SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
           WHERE d.datname = current_database() AND l.locktype = 'advisory' AND NOT l.granted`,
        );
        return rowCount;
      })
      .toBe(1);
    expect(done).toBe(false);
    await cycle.query("SELECT pg_advisory_unlock(hashtext('revenueguard:cycle'))");
    await running;
  } finally {
    cycle.release();
  }
});
