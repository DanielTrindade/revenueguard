import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildSimulator, createDataset } from '@revenueguard/simulator';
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
import { createPool, errorCode } from '../src/db/pool.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://revenueguard:revenueguard@127.0.0.1:5432/revenueguard';
const now = new Date('2026-12-29T12:00:00Z');

const database = `rg_test_${randomBytes(6).toString('hex')}`;
const url = new URL(databaseUrl);
url.pathname = `/${database}`;
const admin = createPool(databaseUrl);
let pool: Pool;
let api: FastifyInstance;
let simulator: FastifyInstance;
let config: CycleConfig;
let logged: MockInstance;
/** Executado a cada leitura na loja ou no PSP, com uma conexão do banco em uso e sem consulta. */
let duringRead: (() => Promise<unknown>) | undefined;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${database}`);
  pool = createPool(url.toString());
  await migrate(pool);
});

afterAll(async () => {
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${database}`);
  await admin.end();
});

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  duringRead = undefined;
  simulator = buildSimulator({
    dataset: createDataset(now),
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
  });
  simulator.addHook('onRequest', async () => {
    await duringRead?.();
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const store = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  config = {
    woocommerce: { url: store, consumerKey: 'ck', consumerSecret: 'cs' },
    mercadoPago: { url: store, accessToken: 'token', referencePrefix: 'WC-' },
    toleranceMs: 5 * 60_000,
  };
  api = buildApi(pool, {
    corrections: { woocommerce: config.woocommerce, mercadoPago: config.mercadoPago },
  });
});

afterEach(async () => {
  await api.close();
  await simulator.close();
  logged.mockRestore();
});

/** Encerra pelo servidor as conexões do banco descartável, como numa queda. */
async function dropConnections() {
  const { rowCount } = await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
    [database],
  );
  // O aviso chega ao cliente logo depois.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return rowCount;
}

const health = async () => (await api.inject({ url: '/health' })).statusCode;

function expectLogWithoutSecrets() {
  const lines = logged.mock.calls.map((call) => String(call[0]));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(Object.keys(JSON.parse(line))).toEqual(expect.arrayContaining(['at', 'error']));
    expect(line).not.toContain(url.password);
    expect(line).not.toContain('postgres://');
  }
}

test('conexão ociosa derrubada é registrada, e a seguinte funciona', async () => {
  expect(await health()).toBe(200);
  expect(await dropConnections()).toBeGreaterThan(0);
  expect(logged).toHaveBeenCalledTimes(1);
  expect(await health()).toBe(200);
  expectLogWithoutSecrets();
});

test('conexão em uso, sem consulta em andamento, pode cair', async () => {
  const client = await pool.connect();
  await dropConnections();
  await expect(client.query('SELECT 1')).rejects.toThrow();
  client.release();
  expect(await health()).toBe(200);
  expectLogWithoutSecrets();
});

test('com o banco fora, a API responde erro e depois volta sem reiniciar', async () => {
  expect(await health()).toBe(200);
  await admin.query(`ALTER DATABASE ${database} ALLOW_CONNECTIONS false`);
  try {
    await dropConnections();
    expect(await health()).toBe(500);
    expect((await api.inject({ url: '/cases' })).statusCode).toBe(500);
  } finally {
    await admin.query(`ALTER DATABASE ${database} ALLOW_CONNECTIONS true`);
  }
  expect(await health()).toBe(200);
  expect((await api.inject({ url: '/cases' })).statusCode).toBe(200);
  expect(logged.mock.calls.map((call) => String(call[0])).join()).toContain('request_failed');
  expectLogWithoutSecrets();
});

test('banco que não responde à conexão vira erro da API antes de o painel desistir', async () => {
  const sockets: Socket[] = [];
  const silent = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const { port } = silent.address() as AddressInfo;
  const stuck = createPool(`postgres://u:p@127.0.0.1:${port}/x`);
  const stuckApi = buildApi(stuck);
  try {
    const started = Date.now();
    expect((await stuckApi.inject({ url: '/cases' })).statusCode).toBe(500);
    // O painel desiste em 5 s.
    expect(Date.now() - started).toBeLessThan(4500);
    expect(logged.mock.calls.join()).toContain('"code":"DB_CONNECT_TIMEOUT"');
  } finally {
    await stuckApi.close();
    await stuck.end();
    for (const socket of sockets) socket.destroy();
    silent.close();
  }
});

test('espera por conexão livre tem o mesmo código', async () => {
  const held = await Promise.all(Array.from({ length: 5 }, () => pool.connect()));
  try {
    const error = await pool.query('SELECT 1').catch((e: Error) => e);
    expect(errorCode(error as Error)).toBe('DB_CONNECT_TIMEOUT');
  } finally {
    for (const client of held) client.release();
  }
});

/** O processo do worker, sem arquivo de ambiente, por um ciclo que falha. */
async function workerError(env: Record<string, string>): Promise<string> {
  const failure = await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../src/worker.ts', import.meta.url)), '--once'],
    {
      env: {
        DATABASE_URL: url.toString(),
        WOOCOMMERCE_URL: config.woocommerce.url,
        WOOCOMMERCE_CONSUMER_KEY: 'ck',
        WOOCOMMERCE_CONSUMER_SECRET: 'cs',
        MERCADO_PAGO_URL: config.mercadoPago.url,
        MERCADO_PAGO_ACCESS_TOKEN: 'token',
        ...env,
      },
    },
  ).catch((error: { stderr: string }) => error);
  return JSON.parse(failure.stderr).error;
}

test('o worker registra só o código de um erro do banco', async () => {
  const wrongUser = new URL(url);
  wrongUser.username = 'usuario_inexistente';
  expect(await workerError({ DATABASE_URL: wrongUser.toString() })).toBe('28P01');
});

test('o worker mantém a mensagem de um erro de coleta', async () => {
  expect(await workerError({ MERCADO_PAGO_ACCESS_TOKEN: 'errado' })).toBe(
    `Error: ${config.mercadoPago.url}/v1/payments/search: HTTP 401`,
  );
});

test('quedas durante a coleta não esgotam as conexões nem deixam a trava presa', async () => {
  duringRead = dropConnections;
  // Mais quedas que o limite de conexões do pool.
  for (let cycle = 0; cycle < 6; cycle++) {
    await expect(runCycle(pool, config, now)).rejects.toThrow();
  }
  duringRead = undefined;
  expect(await runCycle(pool, config, now)).toMatchObject({ opened: expect.any(Number) });
  expectLogWithoutSecrets();
}, 30_000);

test('queda durante uma correção responde erro e não trava o caso', async () => {
  await runCycle(pool, config, now);
  const { rows } = await pool.query(
    "SELECT id FROM reconciliation_cases WHERE order_external_id = '1018'",
  );
  const correct = async (key: string) =>
    await api.inject({
      method: 'POST',
      url: `/cases/${rows[0].id}/corrections`,
      headers: { 'idempotency-key': key },
      payload: { approvedBy: 'Ana' },
    });

  duringRead = async () => {
    duringRead = undefined;
    await dropConnections();
  };
  expect((await correct('chave-0001')).statusCode).toBe(500);
  expect((await correct('chave-0002')).json().correction).toMatchObject({ status: 'applied' });
  expectLogWithoutSecrets();
});
