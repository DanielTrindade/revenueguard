import pg from 'pg';

// bigint chega como texto; os centavos precisam caber em um inteiro seguro.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`bigint fora do limite seguro: ${value}`);
  return number;
});

/**
 * Sem limite, conectar a um banco fora do ar pode esperar minutos pelo sistema operacional. Vale
 * também para a espera por uma conexão livre do pool.
 */
const CONNECT_TIMEOUT_MS = 10_000;

export function createPool(
  connectionString: string,
  { connectTimeoutMs = CONNECT_TIMEOUT_MS }: { connectTimeoutMs?: number } = {},
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: connectTimeoutMs,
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
