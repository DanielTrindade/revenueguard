import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type CorrectionConfig, type CorrectionRecord, requestCorrection } from './corrections.ts';
import { connectWithin, errorCode, REQUEST_DB_BUDGET_MS, type Session } from './db/pool.ts';
import { SETTLED } from './domain/paid-without-settlement.ts';

const STATUSES = ['open', 'investigating', 'resolved', 'false_positive'];

/**
 * Casos cuja baixa, na última coleta, é a do próprio pagamento depois de uma correção aplicada.
 * Fica de fora a cobrança que voltou a ter caso ativo, e o valor não passa do líquido de reembolso.
 * `$1` são os status de pedido com baixa.
 */
const CONFIRMED = `confirmed AS (
  SELECT c.id, c.payment_external_id, c.currency,
    least(c.exposed_cents, p.amount_cents - p.refunded_cents) AS cents
  FROM reconciliation_cases c
  JOIN payments p ON p.external_id = c.payment_external_id
  JOIN orders o ON o.external_id = c.order_external_id
  WHERE c.status = 'resolved' AND c.resolution = 'order_settled'
    AND p.status = 'approved' AND p.currency = c.currency AND p.amount_cents > p.refunded_cents
    AND o.status = ANY($1) AND o.transaction_id = c.payment_external_id
    AND EXISTS (SELECT 1 FROM resolution_audit a WHERE a.case_id = c.id AND a.status = 'applied')
    AND NOT EXISTS (SELECT 1 FROM reconciliation_cases active
      WHERE active.payment_external_id = c.payment_external_id
        AND active.status IN ('open', 'investigating'))
)`;

/** Sem login, o `Host` impede que um domínio apontado para 127.0.0.1 alcance a API. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function buildApi(
  pool: Pool,
  {
    corrections = null,
    dbBudgetMs = REQUEST_DB_BUDGET_MS,
  }: { corrections?: CorrectionConfig | null; dbBudgetMs?: number } = {},
): FastifyInstance {
  const app = Fastify();
  const withDatabase = async <T>(work: (database: Session) => Promise<T>) => {
    const database = await connectWithin(pool, dbBudgetMs);
    try {
      return await work(database);
    } finally {
      database.release();
    }
  };
  // `text/plain` pode ser enviado por outro site sem preflight.
  app.removeContentTypeParser('text/plain');

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host?.replace(/:\d+$/, '').toLowerCase();
    if (!host || !LOCAL_HOSTS.has(host)) {
      return reply.code(403).send({ error: 'host_not_allowed' });
    }
  });

  // Sem isto, uma falha como o banco fora do ar responderia sem deixar rastro no servidor. A
  // mensagem do erro pode citar o usuário do banco, então só o código é registrado.
  app.addHook('onError', async (request, _reply, error) => {
    if ((error.statusCode ?? 500) < 500) return;
    console.error(
      JSON.stringify({
        at: new Date(),
        error: 'request_failed',
        route: request.routeOptions.url,
        code: errorCode(error),
      }),
    );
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
      const correction = await requestCorrection(
        pool,
        corrections,
        {
          caseId: (request.params as { id: number }).id,
          idempotencyKey: request.headers['idempotency-key'] as string,
          approvedBy: (request.body as { approvedBy: string }).approvedBy.trim(),
        },
        dbBudgetMs,
      );
      return reply.code(statusCode(correction)).send({ correction });
    },
  );

  app.get('/health', async () => {
    await withDatabase((database) => database.query('SELECT 1'));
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
      return await withDatabase(async (database) => {
        // O histórico vem na mesma consulta do caso, sem os dados brutos gravados na auditoria.
        const { rows: cases } = await database.query(
          `WITH ${CONFIRMED}
         SELECT c.id, c.rule, c.status, c.priority, c.payment_external_id AS "paymentId",
           c.order_external_id AS "orderId", c.exposed_cents AS "exposedCents", c.currency,
           p.refunded_cents AS "refundedCents",
           o.transaction_id AS "orderTransactionId", c.evidence, c.occurred_at AS "occurredAt",
           c.detected_at AS "detectedAt", c.resolved_at AS "resolvedAt", c.resolution,
           confirmed.cents AS "reconciledCents",
           coalesce((SELECT json_agg(json_build_object(
               'id', a.id, 'idempotencyKey', a.idempotency_key, 'approvedBy', a.approved_by,
               'status', a.status, 'reason', a.reason, 'requestedAt', a.requested_at,
               'finishedAt', a.finished_at,
               'orderStatusBefore', a.before->'order'->>'status',
               'orderStatusAfter', a.after->'order'->>'status') ORDER BY a.id)
             FROM resolution_audit a WHERE a.case_id = c.id), '[]') AS corrections
         FROM reconciliation_cases c JOIN payments p ON p.external_id = c.payment_external_id
         JOIN orders o ON o.external_id = c.order_external_id
         LEFT JOIN confirmed ON confirmed.id = c.id
         WHERE c.status = $2
         ORDER BY (c.priority = 'critical') DESC, c.currency, c.exposed_cents DESC, c.id`,
          [[...SETTLED], status],
        );
        // Cada cobrança conta uma vez, mesmo que apareça em mais de um caso.
        const { rows: underInvestigation } = await database.query(
          `SELECT currency, sum(cents)::bigint AS cents FROM (
           SELECT currency, max(exposed_cents) AS cents FROM reconciliation_cases
           WHERE status IN ('open', 'investigating') GROUP BY payment_external_id, currency
         ) charges GROUP BY currency ORDER BY currency`,
        );
        const { rows: reconciled } = await database.query(
          `WITH ${CONFIRMED}
         SELECT currency, sum(cents)::bigint AS cents FROM (
           SELECT currency, max(cents) AS cents FROM confirmed
           GROUP BY payment_external_id, currency
         ) charges GROUP BY currency ORDER BY currency`,
          [[...SETTLED]],
        );
        const { rows: runs } = await database.query(
          `SELECT finished_at AS "finishedAt", inconclusive
         FROM reconciliation_runs ORDER BY id DESC LIMIT 1`,
        );
        return { cases, underInvestigation, reconciled, lastRun: runs[0] ?? null };
      });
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
