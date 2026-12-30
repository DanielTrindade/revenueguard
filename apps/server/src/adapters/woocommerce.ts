import { toCents } from '../domain/money.ts';
import type { Order } from '../domain/types.ts';
import { getJson } from './http.ts';

export type WooCommerceConfig = { url: string; consumerKey: string; consumerSecret: string };

type RawOrder = {
  id: number;
  status: string;
  currency: string;
  total: string;
  date_modified_gmt: string;
  transaction_id?: string;
  /** Valores negativos, como `"-10.00"`. */
  refunds?: { total: string }[];
};

const PER_PAGE = 100;

export const WRITE_TIMEOUT_MS = 10_000;
export const IDENTIFY_TIMEOUT_MS = 5_000;

/** A loja respondeu e rejeitou a escrita (4xx). */
export class WriteRejectedError extends Error {}

/**
 * Confirma que o alvo se declara o simulador. Qualquer falha ou resposta diferente vale como não.
 */
export async function isSimulator(config: WooCommerceConfig): Promise<boolean> {
  try {
    const response = await fetch(new URL('/__simulator', config.url), {
      redirect: 'error',
      signal: AbortSignal.timeout(IDENTIFY_TIMEOUT_MS),
    });
    const body = (await response.json()) as { simulator?: unknown };
    return response.ok && body.simulator === 'revenueguard';
  } catch {
    return false;
  }
}

export async function fetchOrder(config: WooCommerceConfig, id: string): Promise<Order> {
  const url = new URL(`/wp-json/wc/v3/orders/${encodeURIComponent(id)}`, config.url);
  return toOrder((await getJson(url, authorization(config))) as RawOrder);
}

/**
 * Dá baixa no pedido. Uma única chamada: sem nova tentativa e sem seguir redirecionamento, para
 * não repetir a escrita nem desviá-la do alvo verificado.
 */
export async function markOrderPaid(
  config: WooCommerceConfig,
  id: string,
  transactionId: string,
  timeoutMs = WRITE_TIMEOUT_MS,
): Promise<Order> {
  const response = await fetch(
    new URL(`/wp-json/wc/v3/orders/${encodeURIComponent(id)}`, config.url),
    {
      method: 'PUT',
      headers: {
        authorization: authorization(config),
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ set_paid: true, transaction_id: transactionId }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    const message = `WooCommerce: HTTP ${response.status} ao dar baixa`;
    if (response.status < 500) throw new WriteRejectedError(message);
    throw new Error(message);
  }
  return toOrder((await response.json()) as RawOrder);
}

function authorization({ consumerKey, consumerSecret }: WooCommerceConfig): string {
  return `Basic ${Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64')}`;
}

/**
 * Ordena por ID, que não muda: um pedido alterado durante a paginação não desloca os demais.
 */
export async function fetchOrders(config: WooCommerceConfig, since: Date): Promise<Order[]> {
  const credentials = authorization(config);
  const orders: Order[] = [];
  for (let page = 1; ; page++) {
    const url = new URL('/wp-json/wc/v3/orders', config.url);
    url.search = new URLSearchParams({
      modified_after: since.toISOString().slice(0, 19),
      dates_are_gmt: 'true',
      orderby: 'id',
      order: 'asc',
      per_page: String(PER_PAGE),
      page: String(page),
    }).toString();
    const batch = (await getJson(url, credentials)) as RawOrder[];
    if (!Array.isArray(batch)) throw new Error('WooCommerce: resposta inesperada em orders');
    orders.push(...batch.map(toOrder));
    if (batch.length < PER_PAGE) return orders;
  }
}

/** Descarta o restante do payload, que inclui dados pessoais do comprador. */
function toOrder(raw: RawOrder): Order {
  return {
    externalId: String(raw.id),
    status: raw.status,
    currency: raw.currency,
    totalCents: toCents(raw.total),
    updatedAt: parseDate(`${raw.date_modified_gmt}Z`),
    // A ordem das chaves entra no hash do ledger: mudá-la regrava como novo todo pedido relido.
    transactionId: raw.transaction_id ?? '',
    refundedCents: refundedCents(raw.refunds),
  };
}

function refundedCents(refunds: RawOrder['refunds']): number | null {
  if (!Array.isArray(refunds)) return null;
  return refunds.reduce((sum, { total }) => sum + toCents(String(total).replace(/^-/, '')), 0);
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`WooCommerce: data inválida ${value}`);
  return date;
}
