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
};

const PER_PAGE = 100;

/**
 * Ordena por ID, que não muda: um pedido alterado durante a paginação não desloca os demais.
 */
export async function fetchOrders(config: WooCommerceConfig, since: Date): Promise<Order[]> {
  const credentials = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`);
  const authorization = `Basic ${credentials.toString('base64')}`;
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
    const batch = (await getJson(url, authorization)) as RawOrder[];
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
  };
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`WooCommerce: data inválida ${value}`);
  return date;
}
