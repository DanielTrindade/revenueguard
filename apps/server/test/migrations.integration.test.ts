import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createPool } from '../src/db/pool.ts';

// As migrações 005, 007 e 008 aplicadas sobre um banco já povoado. Dados simulados.

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const database = `rg_test_${randomBytes(6).toString('hex')}`;
const admin = createPool(databaseUrl);
const directory = new URL('../src/db/migrations/', import.meta.url);
let pool: Pool;

const sql = async (name: string) => readFile(new URL(name, directory), 'utf8');

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  pool = createPool(url.toString());
});

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.end();
});

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const earlier = (await readdir(directory)).filter((name) => name < '005').sort();
  for (const name of earlier) await pool.query(await sql(name));
  await pool.query(
    `INSERT INTO orders (external_id, status, currency, total_cents, source_updated_at)
     VALUES ('1018', 'processing', 'BRL', 38990, now())`,
  );
});

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

/** Quantos dias atrás ficaram os cursores depois da migração. */
async function migrate(cursorDays: number, attempts: [string, number][] = []) {
  await pool.query(
    `INSERT INTO sync_cursors (source, synced_until)
     VALUES ('woocommerce', $1), ('mercado_pago', $1)`,
    [daysAgo(cursorDays)],
  );
  for (const [index, [status, days]] of attempts.entries()) {
    await pool.query(
      `INSERT INTO resolution_audit
         (case_id, idempotency_key, approved_by, operation, status, requested_at)
       VALUES ($1, $2, 'Ana', 'mark_order_paid', $3, $4)`,
      [index + 1, `chave-000${index}`, status, daysAgo(days)],
    );
  }
  await pool.query(await sql('005_order_transaction.sql'));
  const { rows } = await pool.query('SELECT source, synced_until FROM sync_cursors');
  const age = (source: string) =>
    Math.round((Date.now() - rows.find((row) => row.source === source).synced_until) / DAY);
  return { orders: age('woocommerce'), payments: age('mercado_pago') };
}

test('recua o cursor de pedidos 30 dias e preserva o resto', async () => {
  expect(await migrate(0)).toEqual({ orders: 30, payments: 0 });
  const { rows } = await pool.query('SELECT external_id, transaction_id FROM orders');
  expect(rows).toEqual([{ external_id: '1018', transaction_id: '' }]);
});

test('worker parado há mais de 30 dias: o cursor não avança', async () => {
  expect((await migrate(90)).orders).toBe(90);
});

test('recua até a correção aplicada mais antiga, ignorando as outras tentativas', async () => {
  const attempts: [string, number][] = [
    ['applied', 45],
    ['applied', 60],
    ['failed', 120],
  ];
  expect((await migrate(1, attempts)).orders).toBe(60);
});

test('sem cursor, não cria um', async () => {
  await pool.query(await sql('005_order_transaction.sql'));
  expect((await pool.query('SELECT 1 FROM sync_cursors')).rowCount).toBe(0);
});

const openCase = async (status: string, transactionId: string, days: number) => {
  await pool.query(await sql('005_order_transaction.sql'));
  await pool.query('UPDATE orders SET status = $1, transaction_id = $2, source_updated_at = $3', [
    status,
    transactionId,
    daysAgo(days),
  ]);
  await pool.query(
    `INSERT INTO payments (external_id, status, order_external_id, currency, amount_cents,
       refunded_cents, method, source_updated_at)
     VALUES ('900018', 'approved', '1018', 'BRL', 38990, 0, 'pix', now())`,
  );
  await pool.query(
    `INSERT INTO reconciliation_cases (rule, payment_external_id, order_external_id, priority,
       exposed_cents, currency, evidence, occurred_at, detected_at)
     VALUES ('paid_without_settlement', '900018', '1018', 'critical', 38990, 'BRL', '{}', now(), now())`,
  );
  await pool.query("INSERT INTO sync_cursors (source, synced_until) VALUES ('woocommerce', now())");
  await pool.query(await sql('007_reread_open_cancelled_cases.sql'));
  const { rows } = await pool.query('SELECT synced_until FROM sync_cursors');
  return Math.round((Date.now() - rows[0].synced_until) / DAY);
};

test('caso aberto de pedido cancelado sem a transação coletada: o cursor volta até ele', async () => {
  expect(await openCase('cancelled', '', 50)).toBe(50);
});

test.each([
  ['pending', ''],
  ['cancelled', '900018'],
])('caso aberto em %s com transação "%s" não move o cursor', async (status, transactionId) => {
  expect(await openCase(status, transactionId, 50)).toBe(0);
});

test('008: relê desde o pedido mais antigo e deixa os reembolsos como não coletados', async () => {
  await pool.query(await sql('005_order_transaction.sql'));
  await pool.query('UPDATE orders SET source_updated_at = $1', [daysAgo(50)]);
  await pool.query("INSERT INTO sync_cursors (source, synced_until) VALUES ('woocommerce', now())");
  await pool.query(await sql('008_order_refunds.sql'));
  const { rows } = await pool.query('SELECT synced_until FROM sync_cursors');
  expect(Math.round((Date.now() - rows[0].synced_until) / DAY)).toBe(50);
  const orders = await pool.query('SELECT refunded_cents FROM orders');
  expect(orders.rows).toEqual([{ refunded_cents: null }]);
});
