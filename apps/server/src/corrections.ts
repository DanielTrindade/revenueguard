import type { Pool } from 'pg';
import { fetchPayment, type MercadoPagoConfig } from './adapters/mercado-pago.ts';
import {
  fetchOrder,
  IDENTIFY_TIMEOUT_MS,
  isSimulator,
  markOrderPaid,
  type WooCommerceConfig,
  WRITE_TIMEOUT_MS,
  WriteRejectedError,
} from './adapters/woocommerce.ts';
import { connectWithin, REQUEST_DB_BUDGET_MS, type Session } from './db/pool.ts';
import { checkCorrection } from './domain/correction.ts';
import { cancelledAfterSettlement, RULE, SETTLED } from './domain/paid-without-settlement.ts';
import type { Order, Payment } from './domain/types.ts';

// Estados, travas e falhas: docs/correcao-no-simulador.md.

export type CorrectionConfig = {
  woocommerce: WooCommerceConfig;
  mercadoPago: MercadoPagoConfig;
  writeTimeoutMs?: number;
  /** Folga além do timeout antes de concluir que uma escrita sem resposta não teve efeito. */
  settleMarginMs?: number;
};

const SETTLE_MARGIN_MS = 60_000;

export type CorrectionRequest = { caseId: number; idempotencyKey: string; approvedBy: string };

export type CorrectionStatus =
  'pending' | 'uncertain' | 'applied' | 'already_settled' | 'refused' | 'failed';

export type CorrectionRecord = {
  id: number;
  caseId: number;
  orderId: string | null;
  idempotencyKey: string;
  approvedBy: string;
  operation: string;
  status: CorrectionStatus;
  reason: string | null;
  before: { order: Order; payment: Payment } | null;
  after: { order: Order } | null;
  requestedAt: Date;
  finishedAt: Date | null;
};

const OPERATION = 'mark_order_paid';

const COLUMNS = `id, case_id AS "caseId", order_external_id AS "orderId",
  idempotency_key AS "idempotencyKey", approved_by AS "approvedBy", operation, status, reason,
  before, after, requested_at AS "requestedAt", finished_at AS "finishedAt"`;

const UNFINISHED = new Set<CorrectionStatus>(['pending', 'uncertain']);

/**
 * Dá baixa no pedido de um caso, no máximo uma vez por chave. Não altera o caso: quem o resolve é
 * a coleta seguinte.
 */
export async function requestCorrection(
  pool: Pool,
  config: CorrectionConfig | null,
  request: CorrectionRequest,
  dbBudgetMs = REQUEST_DB_BUDGET_MS,
): Promise<CorrectionRecord> {
  // As leituras da loja e do PSP têm limites próprios e não contam aqui.
  const client = await connectWithin(pool, dbBudgetMs);
  let lock: string | undefined;
  try {
    let existing = await findByKey(client, request.idempotencyKey);
    if (existing && existing.caseId !== request.caseId) {
      return await refuseNew(client, request, null, 'idempotency_key_reused');
    }
    if (existing && !UNFINISHED.has(existing.status)) return existing;

    const orderId = existing?.orderId ?? (await findCase(client, request.caseId))?.orderId;
    if (!orderId) return await refuseNew(client, request, null, 'case_not_found');

    // Trava de sessão: cai junto com a conexão se o processo morrer.
    const name = `revenueguard:correction:${orderId}`;
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
      [name],
    );
    if (!rows[0]?.locked) {
      return (
        (await findByKey(client, request.idempotencyKey)) ??
        (await refuseNew(client, request, orderId, 'correction_in_progress'))
      );
    }
    lock = name;

    const blocked = await targetProblem(config);
    existing = await findByKey(client, request.idempotencyKey);
    if (existing && existing.caseId !== request.caseId) {
      return await refuseNew(client, request, null, 'idempotency_key_reused');
    }
    if (blocked || !config) {
      const reason = blocked ?? 'corrections_disabled';
      return existing ?? (await refuseNew(client, request, orderId, reason));
    }

    // Antes de qualquer nova escrita, conclui por leitura o que ficou em aberto neste pedido.
    await settleUnfinished(client, config, orderId);
    existing = await findByKey(client, request.idempotencyKey);
    if (existing) return existing;
    // O que continua em aberto, mesmo de outro caso do pedido, ainda pode chegar à loja.
    const { rowCount } = await client.query(
      `SELECT 1 FROM resolution_audit
       WHERE order_external_id = $1 AND status IN ('pending', 'uncertain')`,
      [orderId],
    );
    if (rowCount) {
      return await refuseNew(client, request, orderId, 'previous_outcome_unknown');
    }

    return await attempt(client, config, request, orderId);
  } finally {
    // Se a liberação falhar, a conexão é descartada para a trava não voltar ao pool.
    let broken = false;
    if (lock) {
      await client
        .query('SELECT pg_advisory_unlock(hashtext($1))', [lock])
        .catch(() => (broken = true));
    }
    client.release(broken);
  }
}

async function attempt(
  client: Session,
  config: CorrectionConfig,
  request: CorrectionRequest,
  orderId: string,
): Promise<CorrectionRecord> {
  const { rows } = await client.query<CorrectionRecord>(
    `INSERT INTO resolution_audit
       (case_id, order_external_id, idempotency_key, approved_by, operation, status)
     VALUES ($1, $2, $3, $4, $5, 'pending') ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
    [request.caseId, orderId, request.idempotencyKey, request.approvedBy, OPERATION],
  );
  const claimed = rows[0];
  if (!claimed) {
    const sameKey = await findByKey(client, request.idempotencyKey);
    if (sameKey && sameKey.caseId === request.caseId) return sameKey;
    if (sameKey) return await refuseNew(client, request, orderId, 'idempotency_key_reused');
    // O índice barrou o caso: ou já houve baixa, ou a anterior segue sem confirmação.
    const { rowCount } = await client.query(
      "SELECT 1 FROM resolution_audit WHERE case_id = $1 AND status = 'applied'",
      [request.caseId],
    );
    const reason = rowCount ? 'already_corrected' : 'previous_outcome_unknown';
    return await refuseNew(client, request, orderId, reason);
  }
  const { id } = claimed;

  const item = await findCase(client, request.caseId);
  if (!item || (item.status !== 'open' && item.status !== 'investigating')) {
    return await save(client, id, 'refused', 'case_not_open');
  }
  // Só o caso de pagamento sem baixa tem escrita prevista.
  if (item.rule !== RULE) return await save(client, id, 'refused', 'rule_without_correction');

  let before: { order: Order; payment: Payment };
  try {
    const payment = await fetchPayment(config.mercadoPago, item.paymentId);
    const order = await fetchOrder(config.woocommerce, item.orderId);
    before = { order, payment };
  } catch {
    return await save(client, id, 'failed', 'source_unavailable');
  }

  const check = checkCorrection(item, before.payment, before.order);
  if (check.kind === 'refuse') return await save(client, id, 'refused', check.reason, { before });
  if (check.kind === 'already_settled') {
    return await save(client, id, 'already_settled', null, {
      before,
      after: { order: before.order },
    });
  }

  // `before` e o prazo gravados antes de escrever: sem eles, é certo que nada saiu.
  const writeTimeoutMs = config.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
  // O prazo começa a contar aqui, então inclui a identificação feita antes do envio.
  const settleInMs =
    IDENTIFY_TIMEOUT_MS + writeTimeoutMs + (config.settleMarginMs ?? SETTLE_MARGIN_MS);
  await save(client, id, 'pending', null, { before, settleInMs });

  // As leituras podem demorar, e o endereço pode ter passado a apontar para outra loja.
  if (!(await isSimulator(config.woocommerce))) {
    return await save(client, id, 'refused', 'target_not_simulator');
  }

  // Recusa explícita: a loja respondeu e não aplicou. Diferente da resposta perdida, é certo que a
  // escrita não teve efeito, e uma baixa lida depois não é desta tentativa.
  let refused = false;
  try {
    const order = await markOrderPaid(
      config.woocommerce,
      item.orderId,
      item.paymentId,
      writeTimeoutMs,
    );
    if (SETTLED.has(order.status)) {
      return await conclude(client, id, order, item.paymentId, null);
    }
    // Aceitou o pedido HTTP, mas não reativou.
    refused = order.status === 'cancelled';
  } catch (error) {
    refused = error instanceof WriteRejectedError;
  }

  if (refused) {
    const order = await fetchOrder(config.woocommerce, item.orderId).catch(() => undefined);
    const status = order && SETTLED.has(order.status) ? 'already_settled' : 'failed';
    return await save(client, id, status, 'write_rejected', order ? { after: { order } } : {});
  }

  // Resultado não confirmado pela escrita: registra a dúvida e consulta o pedido.
  const uncertain = await save(client, id, 'uncertain', 'write_unconfirmed');
  const order = await fetchOrder(config.woocommerce, item.orderId).catch(() => undefined);
  if (!order) return uncertain;
  if (tookEffect(order, before.order, item.paymentId)) {
    return await conclude(client, id, order, item.paymentId, 'confirmed_by_read');
  }
  // A escrita ainda pode estar a caminho; a próxima solicitação relê antes de concluir.
  return uncertain;
}

/**
 * Só chame com a trava do pedido: assim, um `pending` é de um processo que parou no meio. A linha
 * continua em aberto, e o índice impede nova escrita no caso, se a leitura falhar ou se ainda não
 * houver baixa dentro do prazo em que a escrita enviada pode chegar.
 */
async function settleUnfinished(client: Session, config: CorrectionConfig, orderId: string) {
  // O prazo é avaliado antes da releitura, para ela nunca ser mais velha que a conclusão.
  const { rows } = await client.query<CorrectionRecord & { expired: boolean }>(
    `SELECT ${COLUMNS}, coalesce(settle_after <= clock_timestamp(), true) AS expired
     FROM resolution_audit
     WHERE order_external_id = $1 AND status IN ('pending', 'uncertain') ORDER BY id`,
    [orderId],
  );
  for (const row of rows) {
    if (!row.before) {
      await save(client, row.id, 'failed', 'interrupted_before_write');
      continue;
    }
    const order = await fetchOrder(config.woocommerce, orderId).catch(() => undefined);
    if (!order) continue;
    const paymentId = row.before.payment.externalId;
    if (tookEffect(order, row.before.order, paymentId)) {
      await conclude(client, row.id, order, paymentId, 'confirmed_by_read');
    } else if (row.expired) {
      await save(client, row.id, 'failed', 'not_applied', { after: { order } });
    }
  }
}

/**
 * O pedido mostra uma baixa: status pago, ou cancelado depois dela, com a transação deste pagamento
 * que não estava lá antes da escrita.
 */
function tookEffect(order: Order, before: Order, paymentId: string) {
  if (SETTLED.has(order.status)) return true;
  return cancelledAfterSettlement(order, paymentId) && before.transactionId !== paymentId;
}

/**
 * Conclui uma escrita enviada cujo pedido tem baixa. Só é desta tentativa se a transação gravada
 * for o pagamento dela; senão a baixa é de outra origem, e `set_paid` já não tem como agir.
 */
async function conclude(
  client: Session,
  id: number,
  order: Order,
  paymentId: string,
  reason: 'confirmed_by_read' | null,
) {
  return order.transactionId === paymentId
    ? await save(client, id, 'applied', reason, { after: { order } })
    : await save(client, id, 'already_settled', 'settled_by_other_transaction', {
        after: { order },
      });
}

/** Todas as travas precisam passar. Devolve o motivo da recusa. */
async function targetProblem(config: CorrectionConfig | null) {
  if (!config) return 'corrections_disabled';
  const url = URL.parse(config.woocommerce.url);
  const local = url !== null && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return local && (await isSimulator(config.woocommerce)) ? null : 'target_not_simulator';
}

async function findCase(client: Session, id: number) {
  const { rows } = await client.query<{
    rule: string;
    status: string;
    paymentId: string;
    orderId: string;
    exposedCents: number;
    currency: string;
  }>(
    `SELECT rule, status, payment_external_id AS "paymentId", order_external_id AS "orderId",
       exposed_cents AS "exposedCents", currency
     FROM reconciliation_cases WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function findByKey(client: Session, key: string) {
  const { rows } = await client.query<CorrectionRecord>(
    `SELECT ${COLUMNS} FROM resolution_audit
     WHERE idempotency_key = $1
       AND (reason IS NULL OR reason NOT IN ('idempotency_key_reused', 'correction_in_progress'))`,
    [key],
  );
  return rows[0];
}

/** Registra a recusa de uma solicitação que não chegou a reservar a chave. */
async function refuseNew(
  client: Session,
  request: CorrectionRequest,
  orderId: string | null,
  reason: string,
): Promise<CorrectionRecord> {
  const { rows } = await client.query<CorrectionRecord>(
    `INSERT INTO resolution_audit (case_id, order_external_id, idempotency_key, approved_by,
       operation, status, reason, finished_at)
     VALUES ($1, $2, $3, $4, $5, 'refused', $6, now())
     ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
    [request.caseId, orderId, request.idempotencyKey, request.approvedBy, OPERATION, reason],
  );
  if (rows[0]) return rows[0];
  // Outra solicitação registrou a mesma chave agora há pouco.
  const winner = await findByKey(client, request.idempotencyKey);
  if (!winner) throw new Error('Auditoria: recusa não registrada');
  if (winner.caseId === request.caseId) return winner;
  return await refuseNew(client, request, orderId, 'idempotency_key_reused');
}

async function save(
  client: Session,
  id: number,
  status: CorrectionStatus,
  reason: string | null,
  {
    before,
    after,
    settleInMs,
  }: {
    before?: CorrectionRecord['before'];
    after?: CorrectionRecord['after'];
    settleInMs?: number;
  } = {},
): Promise<CorrectionRecord> {
  const { rows } = await client.query<CorrectionRecord>(
    `UPDATE resolution_audit SET status = $2, reason = $3,
       before = coalesce($4, before), after = coalesce($5, after),
       settle_after = coalesce(clock_timestamp() + $6 * interval '1 millisecond', settle_after),
       finished_at = CASE WHEN $2 IN ('pending', 'uncertain') THEN NULL ELSE now() END
     WHERE id = $1 AND status IN ('pending', 'uncertain') RETURNING ${COLUMNS}`,
    [
      id,
      status,
      reason,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      settleInMs ?? null,
    ],
  );
  if (!rows[0]) throw new Error(`Auditoria: tentativa ${id} já estava concluída`);
  return rows[0];
}
