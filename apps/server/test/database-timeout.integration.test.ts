import { randomBytes } from 'node:crypto';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { buildSimulator, createDataset, type Dataset } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import { buildApi } from '../src/app.ts';
import { type CycleConfig, runCycle } from '../src/cycle.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');
const BUDGET_MS = 500;

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const url = new URL(databaseUrl);
url.pathname = `/${database}`;
const admin = createPool(databaseUrl);
/** Ligação direta, para conferir o banco sem passar pelo congelamento. */
let direct: Pool;
/** Ligação da API, através do intermediário. */
let pool: Pool;
let proxy: ReturnType<typeof freezableProxy>;
let api: FastifyInstance;
let simulator: FastifyInstance;
let dataset: Dataset;
let config: CycleConfig;
let logged: MockInstance;
let writes: number;
/** Executado quando a loja recebe uma requisição. */
let onStore: (method: string, path: string) => void;

/**
 * Entre a API e o PostgreSQL. `freeze` imita `docker pause`: nada passa, e o servidor só recebe o
 * que foi enviado (e o fim da conexão) no `thaw`. `mute` entrega ao servidor e retém as respostas,
 * como quando o banco conclui a escrita e a confirmação se perde.
 */
function freezableProxy(target: URL) {
  let frozen = false;
  let muted = false;
  let latencyMs = 0;
  const held: (() => void)[] = [];
  const sockets = new Set<Socket>();
  const later = (send: () => void) => (frozen ? held.push(send) : send());
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
    }
    client.on('data', (data) => later(() => upstream.write(data)));
    client.on('close', () => later(() => upstream.end()));
    upstream.on('data', (data) => {
      if (muted) return;
      const send = () => later(() => client.write(data));
      if (latencyMs) setTimeout(send, latencyMs);
      else send();
    });
    upstream.on('close', () => client.destroy());
  });
  return {
    async listen() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    },
    freeze() {
      frozen = true;
    },
    mute() {
      muted = true;
    },
    delay(ms: number) {
      latencyMs = ms;
    },
    thaw() {
      frozen = false;
      muted = false;
      latencyMs = 0;
      for (const send of held.splice(0)) send();
    },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  direct = createPool(url.toString());
  await migrate(direct);
});

afterAll(async () => {
  await direct?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await admin.end();
});

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await direct.query(
    `TRUNCATE source_events, orders, payments, sync_cursors, reconciliation_cases,
     reconciliation_runs, resolution_audit`,
  );
  writes = 0;
  onStore = () => {};
  dataset = createDataset(now);
  simulator = buildSimulator({
    dataset,
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  simulator.addHook('preHandler', async (request) => {
    if (request.method === 'PUT') writes++;
    onStore(request.method, request.url);
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const store = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    woocommerce: { url: store, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url: store, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };
  await runCycle(direct, config, now);

  proxy = freezableProxy(url);
  const through = new URL(url);
  through.port = String(await proxy.listen());
  pool = createPool(through.toString());
  api = buildApi(pool, {
    corrections: { woocommerce: config.woocommerce, mercadoPago: config.mercadoPago },
    dbBudgetMs: BUDGET_MS,
  });
  // Deixa uma conexão aberta no pool.
  expect((await api.inject({ url: '/health' })).statusCode).toBe(200);
});

afterEach(async () => {
  proxy.thaw();
  await api.close();
  await pool.end();
  proxy.close();
  await simulator.close();
  logged.mockRestore();
});

async function correct(key: string) {
  const { rows } = await direct.query(
    "SELECT id FROM reconciliation_cases WHERE order_external_id = '1018'",
  );
  return await api.inject({
    method: 'POST',
    url: `/cases/${rows[0].id}/corrections`,
    headers: { 'idempotency-key': key },
    payload: { approvedBy: 'Ana' },
  });
}

const audit = async () =>
  (await direct.query('SELECT status, reason FROM resolution_audit ORDER BY id')).rows;

/** Sessões que sobraram no banco da conexão abandonada: travas e transações abertas. */
async function leftovers() {
  const { rows } = await direct.query(
    `SELECT (SELECT count(*) FROM pg_locks l JOIN pg_database d ON d.oid = l.database
        WHERE l.locktype = 'advisory' AND d.datname = current_database())::int AS locks,
      (SELECT count(*) FROM pg_stat_activity
        WHERE datname = current_database() AND state LIKE 'idle in transaction%')::int AS open`,
  );
  return rows[0];
}

const loggedCodes = () => logged.mock.calls.map((call) => JSON.parse(String(call[0])).code);

test('banco travado com a conexão aberta vira erro no limite, e a conexão é descartada', async () => {
  proxy.freeze();
  const started = Date.now();
  expect((await api.inject({ url: '/cases' })).statusCode).toBe(500);
  expect(Date.now() - started).toBeLessThan(BUDGET_MS + 500);
  expect(loggedCodes()).toContain('DB_TIMEOUT');
  expect(pool.totalCount).toBe(0);

  proxy.thaw();
  expect((await api.inject({ url: '/cases' })).statusCode).toBe(200);
});

test('o limite soma todas as consultas da requisição', async () => {
  // Cada resposta cabe no limite; as quatro de GET /cases, juntas, não.
  proxy.delay(200);
  const started = Date.now();
  expect((await api.inject({ url: '/cases' })).statusCode).toBe(500);
  expect(Date.now() - started).toBeLessThan(BUDGET_MS + 500);
  expect(loggedCodes()).toContain('DB_TIMEOUT');
});

/** Congela o banco quando a loja recebe `path`; a correção precisa responder erro sem escrever. */
async function freezeAt(path: string) {
  onStore = (_method, requested) => {
    if (requested.startsWith(path)) proxy.freeze();
  };
  expect((await correct('chave-0001')).statusCode).toBe(500);
  expect(writes).toBe(0);
  onStore = () => {};
  proxy.thaw();
  await vi.waitFor(async () => expect(await leftovers()).toEqual({ locks: 0, open: 0 }));
}

test('estouro antes de reservar a chave não deixa registro nem trava', async () => {
  await freezeAt('/__simulator');
  expect(await audit()).toEqual([]);
  expect((await correct('chave-0001')).json().correction).toMatchObject({ status: 'applied' });
  expect(writes).toBe(1);
});

test('estouro com a chave reservada não escreve; o prazo libera o pedido', async () => {
  await freezeAt('/v1/payments/');
  // O banco ainda grava o que já tinha recebido, e o servidor não sabe se a escrita saiu.
  expect((await correct('chave-0001')).json().correction).toMatchObject({ status: 'pending' });
  expect((await correct('chave-0002')).json().correction).toMatchObject({
    reason: 'previous_outcome_unknown',
  });
  await direct.query('UPDATE resolution_audit SET settle_after = clock_timestamp()');
  expect((await correct('chave-0001')).json().correction).toMatchObject({
    status: 'failed',
    reason: 'not_applied',
  });
  expect(writes).toBe(0);
  expect((await correct('chave-0003')).json().correction).toMatchObject({ status: 'applied' });
  expect(writes).toBe(1);
});

test.each([
  ['o registro não chega ao banco', 'freeze'],
  ['o banco grava e a confirmação se perde', 'mute'],
] as const)('estouro depois da escrita (%s): a mesma chave reconcilia', async (_, fault) => {
  onStore = (method) => {
    if (method === 'PUT') proxy[fault]();
  };
  const started = Date.now();
  expect((await correct('chave-0001')).statusCode).toBe(500);
  expect(Date.now() - started).toBeLessThan(BUDGET_MS + 1500);
  expect(writes).toBe(1);
  if (fault === 'mute') expect(await audit()).toEqual([{ status: 'applied', reason: null }]);
  else expect(await audit()).toEqual([{ status: 'pending', reason: null }]);

  onStore = () => {};
  proxy.thaw();
  await vi.waitFor(async () => expect(await leftovers()).toEqual({ locks: 0, open: 0 }));
  expect((await correct('chave-0001')).json().correction).toMatchObject({ status: 'applied' });
  expect((await correct('chave-0002')).statusCode).toBe(409);
  expect(writes).toBe(1);
});
