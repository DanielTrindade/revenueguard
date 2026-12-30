import type { Pool, PoolClient } from 'pg';
import type { Order, Payment } from '../domain/types.ts';
import { MERCADO_PAGO, projectOrder, projectPayment, WOOCOMMERCE } from '../ingest.ts';
import { transaction } from './pool.ts';

export type RebuildSummary = {
  orders: { total: number; changed: number };
  payments: { total: number; changed: number };
};

/** O estado tem linhas que o ledger não explica; a mensagem só cita IDs externos. */
export class LedgerGapError extends Error {}

/** O `payload` volta do banco como JSON: datas em texto. */
type Stored<T> = Omit<T, 'updatedAt' | 'approvedAt' | 'transactionId' | 'refundedCents'> & {
  updatedAt: string;
  approvedAt?: string | null;
  /** Ausente nos eventos de pedido anteriores à migração 005. */
  transactionId?: string;
  /** No pagamento, sempre presente; no pedido, ausente antes da migração 008. */
  refundedCents?: number | null;
};

/**
 * Refaz `orders` e `payments` a partir de `source_events`, sem consultar as fontes. Só insere ou
 * corrige linhas: não apaga nada nem toca em casos, auditoria, execuções ou cursores. É tudo ou
 * nada, e espera o ciclo de coleta em andamento terminar.
 */
export async function rebuild(pool: Pool): Promise<RebuildSummary> {
  const client = await pool.connect();
  try {
    return await transaction(client, async () => {
      // A mesma trava do ciclo (cycle.ts): enquanto durar, ele não coleta.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('revenueguard:cycle'))");

      const orders = await latest<Order>(client, WOOCOMMERCE, 'orders');
      const payments = await latest<Payment>(client, MERCADO_PAGO, 'payments');
      const summary: RebuildSummary = {
        orders: { total: orders.length, changed: 0 },
        payments: { total: payments.length, changed: 0 },
      };

      for (const order of orders) {
        summary.orders.changed += await projectOrder(
          client,
          {
            ...order,
            updatedAt: new Date(order.updatedAt),
            transactionId: order.transactionId ?? '',
            refundedCents: order.refundedCents ?? null,
          },
          'rebuild',
        );
      }
      for (const payment of payments) {
        summary.payments.changed += await projectPayment(
          client,
          {
            ...payment,
            refundedCents: payment.refundedCents as number,
            updatedAt: new Date(payment.updatedAt),
            approvedAt: payment.approvedAt ? new Date(payment.approvedAt) : null,
          },
          'rebuild',
        );
      }
      return summary;
    });
  } finally {
    client.release();
  }
}

/**
 * O evento que vale para cada registro: o de data mais nova na origem e, no empate, o que chegou
 * por último. É o mesmo resultado que a ingestão constrói evento a evento.
 */
async function latest<T>(
  client: PoolClient,
  source: string,
  table: 'orders' | 'payments',
): Promise<Stored<T>[]> {
  // Uma linha sem evento não pode ser refeita, e apagá-la perderia o único registro dela.
  const orphans = await client.query<{ external_id: string }>(
    `SELECT external_id FROM ${table} t WHERE NOT EXISTS (
       SELECT 1 FROM source_events e WHERE e.source = $1 AND e.external_id = t.external_id)
     ORDER BY external_id`,
    [source],
  );
  if (orphans.rowCount) {
    const ids = orphans.rows.slice(0, 10).map((row) => row.external_id);
    throw new LedgerGapError(
      `${orphans.rowCount} linha(s) de ${table} sem evento no ledger, como ${ids.join(', ')}. ` +
        'Nada foi alterado.',
    );
  }

  const { rows } = await client.query<{ payload: Stored<T> }>(
    `SELECT DISTINCT ON (external_id) payload FROM source_events WHERE source = $1
     ORDER BY external_id, source_updated_at DESC, id DESC`,
    [source],
  );
  return rows.map((row) => row.payload);
}
