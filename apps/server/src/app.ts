import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type CorrectionConfig, type CorrectionRecord, requestCorrection } from './corrections.ts';

const STATUSES = ['open', 'investigating', 'resolved', 'false_positive'];

/** Sem login, o `Host` impede que um domínio apontado para 127.0.0.1 alcance a API. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function buildApi(
  pool: Pool,
  { corrections = null }: { corrections?: CorrectionConfig | null } = {},
): FastifyInstance {
  const app = Fastify();
  // `text/plain` pode ser enviado por outro site sem preflight.
  app.removeContentTypeParser('text/plain');

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host?.replace(/:\d+$/, '').toLowerCase();
    if (!host || !LOCAL_HOSTS.has(host)) {
      return reply.code(403).send({ error: 'host_not_allowed' });
    }
  });

  app.post(
    '/cases/:id/corrections',
    {
      // Sem CORS: navegadores mandam `Origin` em todo POST, e o painel chama pelo servidor.
      onRequest: async (request, reply) => {
        if (request.headers.origin !== undefined) {
          return reply.code(403).send({ error: 'browser_not_allowed' });
        }
        const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
        if (type !== 'application/json') {
          return reply.code(415).send({ error: 'json_required' });
        }
      },
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
        },
        headers: {
          type: 'object',
          required: ['idempotency-key'],
          properties: {
            'idempotency-key': { type: 'string', pattern: '^[A-Za-z0-9_.:-]{8,200}$' },
          },
        },
        body: {
          type: 'object',
          required: ['approvedBy'],
          // Pelo menos um caractere visível e nenhum de controle (o NUL nem cabe no PostgreSQL).
          properties: {
            approvedBy: { type: 'string', maxLength: 100, pattern: '^(?=.*\\S)\\P{Cc}*$' },
          },
        },
      },
    },
    async (request, reply) => {
      const correction = await requestCorrection(pool, corrections, {
        caseId: (request.params as { id: number }).id,
        idempotencyKey: request.headers['idempotency-key'] as string,
        approvedBy: (request.body as { approvedBy: string }).approvedBy.trim(),
      });
      return reply.code(statusCode(correction)).send({ correction });
    },
  );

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
      // O histórico vem na mesma consulta do caso, sem os dados brutos gravados na auditoria.
      const { rows: cases } = await pool.query(
        `SELECT c.id, c.rule, c.status, c.priority, c.payment_external_id AS "paymentId",
           c.order_external_id AS "orderId", c.exposed_cents AS "exposedCents", c.currency,
           p.refunded_cents AS "refundedCents", c.evidence, c.occurred_at AS "occurredAt",
           c.detected_at AS "detectedAt", c.resolved_at AS "resolvedAt", c.resolution,
           coalesce((SELECT json_agg(json_build_object(
               'id', a.id, 'idempotencyKey', a.idempotency_key, 'approvedBy', a.approved_by,
               'status', a.status, 'reason', a.reason, 'requestedAt', a.requested_at,
               'finishedAt', a.finished_at,
               'orderStatusBefore', a.before->'order'->>'status',
               'orderStatusAfter', a.after->'order'->>'status') ORDER BY a.id)
             FROM resolution_audit a WHERE a.case_id = c.id), '[]') AS corrections
         FROM reconciliation_cases c JOIN payments p ON p.external_id = c.payment_external_id
         WHERE c.status = $1
         ORDER BY (c.priority = 'critical') DESC, c.exposed_cents DESC, c.id`,
        [status],
      );
      // Cada cobrança conta uma vez, mesmo que apareça em mais de um caso.
      const { rows: underInvestigation } = await pool.query(
        `SELECT currency, sum(cents)::bigint AS cents FROM (
           SELECT currency, max(exposed_cents) AS cents FROM reconciliation_cases
           WHERE status IN ('open', 'investigating') GROUP BY payment_external_id, currency
         ) charges GROUP BY currency ORDER BY currency`,
      );
      // Só o que a coleta confirmou depois de uma correção aplicada; o resto não é atribuído a ela.
      const { rows: reconciled } = await pool.query(
        `SELECT currency, sum(cents)::bigint AS cents FROM (
           SELECT currency, max(exposed_cents) AS cents FROM reconciliation_cases c
           WHERE status = 'resolved' AND resolution = 'order_settled' AND EXISTS (
             SELECT 1 FROM resolution_audit a WHERE a.case_id = c.id AND a.status = 'applied')
           GROUP BY payment_external_id, currency
         ) charges GROUP BY currency ORDER BY currency`,
      );
      const { rows: runs } = await pool.query(
        `SELECT finished_at AS "finishedAt", inconclusive
         FROM reconciliation_runs ORDER BY id DESC LIMIT 1`,
      );
      return { cases, underInvestigation, reconciled, lastRun: runs[0] ?? null };
    },
  );

  return app;
}

function statusCode({ status, reason }: CorrectionRecord): number {
  if (status === 'applied' || status === 'already_settled') return 200;
  if (status === 'pending' || status === 'uncertain') return 202;
  if (status === 'failed') return 502;
  if (reason === 'case_not_found') return 404;
  if (reason === 'corrections_disabled' || reason === 'target_not_simulator') return 403;
  if (reason === 'idempotency_key_reused') return 422;
  return 409;
}
