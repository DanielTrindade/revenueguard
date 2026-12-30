import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { OrderWithTransaction } from './adapters/woocommerce.ts';
import type { Order, Payment } from './domain/types.ts';

export const WOOCOMMERCE = 'woocommerce';
export const MERCADO_PAGO = 'mercado_pago';

/** Registra o evento uma única vez, mesmo que a fonte o entregue várias. Diz se ele era novo. */
async function append(client: PoolClient, source: string, record: Order | Payment) {
  const payload = JSON.stringify(record);
  const hash = createHash('sha256').update(payload).digest('hex');
  const { rowCount } = await client.query(
    `INSERT INTO source_events (source, external_id, source_updated_at, payload_hash, payload)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [source, record.externalId, record.updatedAt, hash, payload],
  );
  return rowCount === 1;
}

// Só um evento novo no ledger muda o estado: uma reentrega não desfaz o que chegou depois dela. Um
// evento atrasado (mais antigo que o estado atual) também não sobrescreve nada. Assim o estado
// depende só do ledger, e pode ser reconstruído a partir dele (db/rebuild.ts).

export async function ingestOrder(client: PoolClient, order: OrderWithTransaction): Promise<void> {
  if (await append(client, WOOCOMMERCE, order)) await projectOrder(client, order, 'ingest');
}

export async function ingestPayment(client: PoolClient, payment: Payment): Promise<void> {
  if (await append(client, MERCADO_PAGO, payment)) await projectPayment(client, payment, 'ingest');
}

/**
 * Na ingestão, grava o que não for mais antigo que o estado atual. Na reconstrução, o registro
 * recebido já é o vencedor do ledger e substitui qualquer linha diferente dele.
 */
type Mode = 'ingest' | 'rebuild';

const replaces = (table: 'orders' | 'payments', mode: Mode) =>
  mode === 'ingest'
    ? `excluded.source_updated_at >= ${table}.source_updated_at`
    : `(${table}.*) IS DISTINCT FROM (excluded.*)`;

/** Devolve quantas linhas foram inseridas ou alteradas. */
export async function projectOrder(
  client: PoolClient,
  order: OrderWithTransaction,
  mode: Mode,
): Promise<number> {
  const { rowCount } = await client.query(
    `INSERT INTO orders (external_id, status, currency, total_cents, source_updated_at,
       transaction_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (external_id) DO UPDATE SET
       status = excluded.status, currency = excluded.currency,
       total_cents = excluded.total_cents, source_updated_at = excluded.source_updated_at,
       transaction_id = excluded.transaction_id
     WHERE ${replaces('orders', mode)}`,
    [
      order.externalId,
      order.status,
      order.currency,
      order.totalCents,
      order.updatedAt,
      order.transactionId,
    ],
  );
  return rowCount ?? 0;
}

/** Devolve quantas linhas foram inseridas ou alteradas. */
export async function projectPayment(
  client: PoolClient,
  payment: Payment,
  mode: Mode,
): Promise<number> {
  const { rowCount } = await client.query(
    `INSERT INTO payments (external_id, status, order_external_id, currency, amount_cents,
       refunded_cents, method, approved_at, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (external_id) DO UPDATE SET
       status = excluded.status, order_external_id = excluded.order_external_id,
       currency = excluded.currency, amount_cents = excluded.amount_cents,
       refunded_cents = excluded.refunded_cents, method = excluded.method,
       approved_at = excluded.approved_at, source_updated_at = excluded.source_updated_at
     WHERE ${replaces('payments', mode)}`,
    [
      payment.externalId,
      payment.status,
      payment.orderExternalId,
      payment.currency,
      payment.amountCents,
      payment.refundedCents,
      payment.method,
      payment.approvedAt,
      payment.updatedAt,
    ],
  );
  return rowCount ?? 0;
}
