import type { PoolClient } from 'pg';
import { evaluate, RULE } from './domain/paid-without-settlement.ts';
import { evaluateRefund, REFUND_RULE } from './domain/refund-not-reflected.ts';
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
  order_refunded_cents: number | null;
  active_rules: string[];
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
       o.refunded_cents AS order_refunded_cents,
       ARRAY(SELECT c.rule FROM reconciliation_cases c
         WHERE c.payment_external_id = p.external_id
         AND c.status IN ('open', 'investigating')) AS active_rules
     FROM payments p LEFT JOIN orders o ON o.external_id = p.order_external_id
     ORDER BY p.external_id`,
  );

  const chargesByOrder = Map.groupBy(rows.map(paymentFrom), (charge) => charge.orderExternalId);

  for (const row of rows) {
    const payment = paymentFrom(row);
    const order = orderFrom(row);
    const context = { now, toleranceMs };
    const otherCharges = payment.orderExternalId
      ? (chargesByOrder.get(payment.orderExternalId) ?? []).filter(
          (charge) => charge.externalId !== payment.externalId,
        )
      : [];
    const verdicts = [
      {
        rule: RULE,
        verdict: evaluate(payment, order, context),
        occurredAt: payment.approvedAt ?? payment.updatedAt,
      },
      {
        rule: REFUND_RULE,
        verdict: evaluateRefund(payment, order, { ...context, otherCharges }),
        occurredAt: payment.updatedAt,
      },
    ];

    for (const { rule, verdict, occurredAt } of verdicts) {
      if (verdict.kind === 'waiting') summary.waiting++;
      // Um motivo por cobrança: o painel procura a evidência desatualizada pelo pagamento.
      if (
        verdict.kind === 'inconclusive' &&
        summary.inconclusive.at(-1)?.paymentId !== payment.externalId
      ) {
        summary.inconclusive.push({ paymentId: payment.externalId, reason: verdict.reason });
      }
      if (verdict.kind === 'ok' && row.active_rules.includes(rule)) {
        const { rowCount } = await client.query(
          `UPDATE reconciliation_cases SET status = 'resolved', resolved_at = $3, resolution = $4
           WHERE rule = $1 AND payment_external_id = $2 AND status IN ('open', 'investigating')`,
          [rule, payment.externalId, now, verdict.reason],
        );
        summary.resolved += rowCount ?? 0;
      }
      if (verdict.kind === 'divergent' && order) {
        // Valores só entram na evidência da regra que os compara.
        const refunds = 'refundedCents' in verdict;
        const evidence = {
          payment: {
            id: payment.externalId,
            status: payment.status,
            method: payment.method,
            ...('refundedCents' in verdict && { refundedCents: verdict.refundedCents }),
          },
          ...('otherPaid' in verdict &&
            verdict.otherPaid.length > 0 && { otherPaid: verdict.otherPaid }),
          order: {
            id: order.externalId,
            status: order.status,
            updatedAt: order.updatedAt,
            ...(refunds && { refundedCents: order.refundedCents }),
          },
        };
        // `xmax = 0` só é verdadeiro na linha recém-inserida. Falso positivo não é reaberto.
        const { rows: saved } = await client.query<{ inserted: boolean }>(
          `INSERT INTO reconciliation_cases (rule, payment_external_id, order_external_id,
             priority, exposed_cents, currency, evidence, occurred_at, detected_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
           WHERE NOT EXISTS (SELECT 1 FROM reconciliation_cases
             WHERE rule = $1 AND payment_external_id = $2 AND status = 'false_positive')
           ON CONFLICT (rule, payment_external_id) WHERE status IN ('open', 'investigating')
           DO UPDATE SET priority = excluded.priority, exposed_cents = excluded.exposed_cents,
             evidence = excluded.evidence,
             -- No reembolso, a data acompanha o pagamento: um novo reembolso a atualiza.
             occurred_at = CASE WHEN $10 THEN excluded.occurred_at
               ELSE reconciliation_cases.occurred_at END
           RETURNING xmax = 0 AS inserted`,
          [
            rule,
            payment.externalId,
            order.externalId,
            verdict.priority,
            verdict.exposedCents,
            payment.currency,
            JSON.stringify(evidence),
            occurredAt,
            now,
            refunds,
          ],
        );
        if (saved[0]?.inserted) summary.opened++;
      }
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
    refundedCents: row.order_refunded_cents,
  };
}
