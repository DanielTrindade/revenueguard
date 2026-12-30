import type { Pool, PoolClient } from 'pg';
import { fetchPayments, type MercadoPagoConfig } from './adapters/mercado-pago.ts';
import { fetchOrders, type WooCommerceConfig } from './adapters/woocommerce.ts';
import { transaction } from './db/pool.ts';
import { ingestOrder, ingestPayment, MERCADO_PAGO, WOOCOMMERCE } from './ingest.ts';
import { type RunSummary, reconcile } from './reconcile.ts';

export type CycleConfig = {
  woocommerce: WooCommerceConfig;
  mercadoPago: MercadoPagoConfig;
  toleranceMs: number;
};

const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
/** Relê os últimos minutos para não perder alterações feitas durante a coleta anterior. */
const OVERLAP_MS = 10 * 60 * 1000;

/** Falha ao coletar da loja ou do PSP. A mensagem vem dos adaptadores e pode ser registrada. */
export class SourceError extends Error {}

const fromSource = <T>(read: Promise<T>) =>
  read.catch((error: Error) => {
    throw new SourceError(error.message, { cause: error });
  });

/** Coleta, registra e concilia. Devolve `null` se outro ciclo já estiver em andamento. */
export async function runCycle(
  pool: Pool,
  config: CycleConfig,
  now: Date = new Date(),
): Promise<RunSummary | null> {
  const client = await pool.connect();
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('revenueguard:cycle')) AS locked",
    );
    locked = rows[0]?.locked ?? false;
    if (!locked) return null;

    // Pagamentos primeiro: na ordem inversa, um pedido baixado entre as duas leituras
    // pareceria uma divergência. Se uma fonte falhar, nada é conciliado com dados parciais.
    const paymentsSince = await since(client, MERCADO_PAGO, now);
    const payments = await fromSource(fetchPayments(config.mercadoPago, paymentsSince));
    const ordersSince = await since(client, WOOCOMMERCE, now);
    const orders = await fromSource(fetchOrders(config.woocommerce, ordersSince));

    return await transaction(client, async () => {
      for (const order of orders) await ingestOrder(client, order);
      for (const payment of payments) await ingestPayment(client, payment);
      await advance(client, WOOCOMMERCE, orders);
      await advance(client, MERCADO_PAGO, payments);
      return await reconcile(client, { now, toleranceMs: config.toleranceMs });
    });
  } finally {
    // Se a liberação falhar, a conexão é descartada: não volta ao pool nem guarda a trava.
    let broken = false;
    if (locked) {
      await client
        .query("SELECT pg_advisory_unlock(hashtext('revenueguard:cycle'))")
        .catch(() => (broken = true));
    }
    client.release(broken);
  }
}

async function since(client: PoolClient, source: string, now: Date): Promise<Date> {
  const { rows } = await client.query<{ synced_until: Date }>(
    'SELECT synced_until FROM sync_cursors WHERE source = $1',
    [source],
  );
  const cursor = rows[0]?.synced_until;
  return new Date(cursor ? cursor.getTime() - OVERLAP_MS : now.getTime() - LOOKBACK_MS);
}

async function advance(client: PoolClient, source: string, records: { updatedAt: Date }[]) {
  if (records.length === 0) return;
  const latest = new Date(Math.max(...records.map(({ updatedAt }) => updatedAt.getTime())));
  await client.query(
    `INSERT INTO sync_cursors (source, synced_until) VALUES ($1, $2)
     ON CONFLICT (source) DO UPDATE
       SET synced_until = greatest(sync_cursors.synced_until, excluded.synced_until)`,
    [source, latest],
  );
}
