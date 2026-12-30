import pg from 'pg';

// bigint chega como texto; os centavos precisam caber em um inteiro seguro.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`bigint fora do limite seguro: ${value}`);
  return number;
});

/**
 * Sem limite, conectar a um banco fora do ar pode esperar minutos pelo sistema operacional. Fica
 * abaixo dos 5 s do painel, para ele receber o erro da API. Vale também para a espera por uma
 * conexão livre do pool.
 */
const CONNECT_TIMEOUT_MS = 3_000;

/** O `pg` não dá código ao estouro desse limite, só a mensagem: na conexão nova e na fila. */
const CONNECT_TIMEOUTS = new Set([
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
]);

/**
 * Quanto as esperas pelo banco podem somar em uma requisição da API: abaixo dos 5 s do painel.
 * Vale só para quem usa `connectWithin`; worker e migrações não têm limite.
 */
export const REQUEST_DB_BUDGET_MS = 4_000;

export class DatabaseTimeoutError extends Error {
  readonly code = 'DB_TIMEOUT';
  constructor() {
    super('O banco não respondeu dentro do limite');
  }
}

export type Session = {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
  release(broken?: boolean): void;
};

/**
 * Conexão cujas esperas pelo banco, somadas à da própria conexão, não passam de `budgetMs`. O `pg`
 * não interrompe uma consulta, então o estouro fecha a conexão: ela não volta ao pool, nada mais é
 * enviado por ela, e o servidor desfaz a transação e solta as travas quando percebe a queda. O que
 * já tinha sido enviado ainda pode ser concluído: o resultado é incerto.
 */
export async function connectWithin(pool: pg.Pool, budgetMs: number): Promise<Session> {
  let started = Date.now();
  const client = await pool.connect();
  let left = budgetMs - (Date.now() - started);
  let expired = false;
  const expire = () => {
    expired = true;
    // Com consulta em andamento, `end` derruba o socket sem esperar o servidor.
    void (client as unknown as pg.Client).end().catch(() => {});
  };
  return {
    async query<R extends pg.QueryResultRow>(text: string, values?: unknown[]) {
      if (!expired && left <= 0) expire();
      if (expired) throw new DatabaseTimeoutError();
      started = Date.now();
      const timer = setTimeout(expire, left);
      try {
        return await client.query<R>(text, values);
      } catch (error) {
        throw expired ? new DatabaseTimeoutError() : error;
      } finally {
        clearTimeout(timer);
        left -= Date.now() - started;
      }
    },
    release: (broken) => client.release(broken || expired),
  };
}

/** O que registrar de um erro do banco: a mensagem pode citar o usuário. */
export function errorCode(error: Error & { code?: string }): string {
  if (CONNECT_TIMEOUTS.has(error.message)) return 'DB_CONNECT_TIMEOUT';
  return error.code ?? error.name;
}

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // Sem ouvinte, o `error` de uma conexão derrubada encerra o processo. O pool só ouve as ociosas,
  // daí um ouvinte em cada conexão; o do pool fica vazio para não registrar a mesma queda duas vezes.
  pool.on('connect', (client) => client.on('error', logConnectionLost));
  pool.on('error', () => {});
  return pool;
}

/** Só o código: o objeto de erro e o cliente carregam a senha do banco. */
function logConnectionLost(error: Error & { code?: string }) {
  console.error(
    JSON.stringify({ at: new Date(), error: 'database_connection_lost', code: error.code }),
  );
}

export async function transaction<T>(client: pg.PoolClient, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
