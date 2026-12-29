import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';

const STATUSES = ['open', 'investigating', 'resolved', 'false_positive'];

export function buildApi(pool: Pool): FastifyInstance {
  const app = Fastify();

  app.get('/health', async () => {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  });

  app.get(
    '/cases',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: { status: { type: 'string', enum: STATUSES, default: 'open' } },
        },
      },
    },
    async (request) => {
      const { status } = request.query as { status: string };
      const { rows: cases } = await pool.query(
        `SELECT id, rule, status, priority, payment_external_id AS "paymentId",
           order_external_id AS "orderId", exposed_cents AS "exposedCents", currency, evidence,
           occurred_at AS "occurredAt", detected_at AS "detectedAt",
           resolved_at AS "resolvedAt", resolution
         FROM reconciliation_cases WHERE status = $1
         ORDER BY (priority = 'critical') DESC, exposed_cents DESC, id`,
        [status],
      );
      // Cada cobrança conta uma vez, mesmo que apareça em mais de um caso.
      const { rows: underInvestigation } = await pool.query(
        `SELECT currency, sum(cents)::bigint AS cents FROM (
           SELECT currency, max(exposed_cents) AS cents FROM reconciliation_cases
           WHERE status IN ('open', 'investigating') GROUP BY payment_external_id, currency
         ) charges GROUP BY currency ORDER BY currency`,
      );
      const { rows: runs } = await pool.query(
        `SELECT finished_at AS "finishedAt", inconclusive
         FROM reconciliation_runs ORDER BY id DESC LIMIT 1`,
      );
      return { cases, underInvestigation, lastRun: runs[0] ?? null };
    },
  );

  return app;
}
