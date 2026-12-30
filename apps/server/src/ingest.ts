import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { OrderWithTransaction } from './adapters/woocommerce.ts';
import type { Order, Payment } from './domain/types.ts';

export const WOOCOMMERCE = 'woocommerce';
export const MERCADO_PAGO = 'mercado_pago';

/** Registra o evento uma única vez, mesmo que a fonte o entregue várias. */
async function append(client: PoolClient, source: string, record: Order | Payment) {
  const payload = JSON.stringify(record);
  const hash = createHash('sha256').update(payload).digest('hex');
  await client.query(
    `INSERT INTO source_events (source, external_id, source_updated_at, payload_hash, payload)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [source, record.externalId, record.updatedAt, hash, payload],
  );
}

// Nas duas projeções, um evento atrasado (mais antigo que o estado atual) não sobrescreve nada.

export async function ingestOrder(client: PoolClient, order: OrderWithTransaction): Promise<void> {
  await append(client, WOOCOMMERCE, order);
  await client.query(
    `INSERT INTO orders (external_id, status, currency, total_cents, source_updated_at,
       transaction_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (external_id) DO UPDATE SET
       status = excluded.status, currency = excluded.currency,
       total_cents = excluded.total_cents, source_updated_at = excluded.source_updated_at,
       transaction_id = excluded.transaction_id
     WHERE excluded.source_updated_at >= orders.source_updated_at`,
    [
      order.externalId,
      order.status,
      order.currency,
      order.totalCents,
      order.updatedAt,
      order.transactionId,
    ],
  );
}

export async function ingestPayment(client: PoolClient, payment: Payment): Promise<void> {
  await append(client, MERCADO_PAGO, payment);
  await client.query(
    `INSERT INTO payments (external_id, status, order_external_id, currency, amount_cents,
       refunded_cents, method, approved_at, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (external_id) DO UPDATE SET
       status = excluded.status, order_external_id = excluded.order_external_id,
       currency = excluded.currency, amount_cents = excluded.amount_cents,
       refunded_cents = excluded.refunded_cents, method = excluded.method,
       approved_at = excluded.approved_at, source_updated_at = excluded.source_updated_at
     WHERE excluded.source_updated_at >= payments.source_updated_at`,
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
}
