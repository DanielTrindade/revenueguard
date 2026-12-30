import type { PoolClient } from 'pg';
import { evaluate, RULE } from './domain/paid-without-settlement.ts';
import type { Order, Payment } from './domain/types.ts';

export type RunSummary = {
  opened: number;
  resolved: number;
  waiting: number;
  inconclusive: { paymentId: string; reason: string }[];
};

type Row = {
  payment_id: string;
  payment_status: string;
  order_ref: string | null;
  payment_currency: string;
  amount_cents: number;
  refunded_cents: number;
  method: string;
  approved_at: Date | null;
  payment_updated_at: Date;
  order_id: string | null;
  order_status: string;
  order_currency: string;
  total_cents: number;
  transaction_id: string;
  order_updated_at: Date;
  has_active_case: boolean;
};

/** Reavalia todos os pagamentos. Rodar de novo sobre os mesmos dados não muda nada. */
export async function reconcile(
  client: PoolClient,
  { now, toleranceMs }: { now: Date; toleranceMs: number },
): Promise<RunSummary> {
  const summary: RunSummary = { opened: 0, resolved: 0, waiting: 0, inconclusive: [] };
  const { rows } = await client.query<Row>(
    `SELECT p.external_id AS payment_id, p.status AS payment_status,
       p.order_external_id AS order_ref, p.currency AS payment_currency, p.amount_cents,
       p.refunded_cents, p.method, p.approved_at, p.source_updated_at AS payment_updated_at,
       o.external_id AS order_id, o.status AS order_status, o.currency AS order_currency,
       o.total_cents, o.transaction_id, o.source_updated_at AS order_updated_at,
       EXISTS (SELECT 1 FROM reconciliation_cases c WHERE c.rule = $1
         AND c.payment_external_id = p.external_id
         AND c.status IN ('open', 'investigating')) AS has_active_case
     FROM payments p LEFT JOIN orders o ON o.external_id = p.order_external_id
     ORDER BY p.external_id`,
    [RULE],
  );

  for (const row of rows) {
    const payment = paymentFrom(row);
    const order = orderFrom(row);
    const verdict = evaluate(payment, order, { now, toleranceMs });

    if (verdict.kind === 'waiting') summary.waiting++;
    if (verdict.kind === 'inconclusive') {
      summary.inconclusive.push({ paymentId: payment.externalId, reason: verdict.reason });
    }
    if (verdict.kind === 'ok' && row.has_active_case) {
      const { rowCount } = await client.query(
        `UPDATE reconciliation_cases SET status = 'resolved', resolved_at = $3, resolution = $4
         WHERE rule = $1 AND payment_external_id = $2 AND status IN ('open', 'investigating')`,
        [RULE, payment.externalId, now, verdict.reason],
      );
      summary.resolved += rowCount ?? 0;
    }
    if (verdict.kind === 'divergent' && order) {
      const evidence = {
        payment: { id: payment.externalId, status: payment.status, method: payment.method },
        order: { id: order.externalId, status: order.status, updatedAt: order.updatedAt },
      };
      // `xmax = 0` só é verdadeiro na linha recém-inserida. Falso positivo não é reaberto.
      const { rows: saved } = await client.query<{ inserted: boolean }>(
        `INSERT INTO reconciliation_cases (rule, payment_external_id, order_external_id, priority,
           exposed_cents, currency, evidence, occurred_at, detected_at)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
         WHERE NOT EXISTS (SELECT 1 FROM reconciliation_cases
           WHERE rule = $1 AND payment_external_id = $2 AND status = 'false_positive')
         ON CONFLICT (rule, payment_external_id) WHERE status IN ('open', 'investigating')
         DO UPDATE SET priority = excluded.priority, exposed_cents = excluded.exposed_cents,
           evidence = excluded.evidence
         RETURNING xmax = 0 AS inserted`,
        [
          RULE,
          payment.externalId,
          order.externalId,
          verdict.priority,
          verdict.exposedCents,
          payment.currency,
          JSON.stringify(evidence),
          payment.approvedAt ?? payment.updatedAt,
          now,
        ],
      );
      if (saved[0]?.inserted) summary.opened++;
    }
  }

  await client.query(
    `INSERT INTO reconciliation_runs (finished_at, opened, resolved, waiting, inconclusive)
     VALUES ($1, $2, $3, $4, $5)`,
    [now, summary.opened, summary.resolved, summary.waiting, JSON.stringify(summary.inconclusive)],
  );
  return summary;
}

function paymentFrom(row: Row): Payment {
  return {
    externalId: row.payment_id,
    status: row.payment_status,
    orderExternalId: row.order_ref,
    currency: row.payment_currency,
    amountCents: row.amount_cents,
    refundedCents: row.refunded_cents,
    method: row.method,
    approvedAt: row.approved_at,
    updatedAt: row.payment_updated_at,
  };
}

function orderFrom(row: Row): Order | undefined {
  if (row.order_id === null) return undefined;
  return {
    externalId: row.order_id,
    status: row.order_status,
    currency: row.order_currency,
    totalCents: row.total_cents,
    transactionId: row.transaction_id,
    updatedAt: row.order_updated_at,
  };
}
