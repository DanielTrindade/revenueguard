import { required } from './config.ts';
import { createPool, errorCode } from './db/pool.ts';
import { LedgerGapError, rebuild } from './db/rebuild.ts';

const pool = createPool(required('DATABASE_URL'));
try {
  const { orders, payments } = await rebuild(pool);
  console.log(
    `Estado reconstruído a partir do ledger. ` +
      `Pedidos: ${orders.total} (${orders.changed} inseridos ou corrigidos). ` +
      `Pagamentos: ${payments.total} (${payments.changed} inseridos ou corrigidos).`,
  );
} catch (error) {
  // Fora da falta de evento, o erro é do banco: só o código.
  console.error(error instanceof LedgerGapError ? error.message : errorCode(error as Error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
