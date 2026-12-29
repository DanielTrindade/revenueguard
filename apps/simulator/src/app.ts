import Fastify, { type FastifyInstance } from 'fastify';
import type { Dataset } from './dataset.ts';

export type SimulatorOptions = {
  dataset: Dataset;
  consumerKey: string;
  consumerSecret: string;
  accessToken: string;
};

type Query = Record<string, string | undefined>;

/** Imita só os trechos do WooCommerce e do Mercado Pago que o RevenueGuard consome. */
export function buildSimulator(options: SimulatorOptions): FastifyInstance {
  const { dataset } = options;
  const app = Fastify();
  const basic = `Basic ${Buffer.from(`${options.consumerKey}:${options.consumerSecret}`).toString('base64')}`;

  app.get('/wp-json/wc/v3/orders', async (request, reply) => {
    if (request.headers.authorization !== basic) {
      return reply.code(401).send({ code: 'woocommerce_rest_cannot_view' });
    }
    const query = request.query as Query;
    const perPage = Number(query.per_page ?? 10);
    const page = Number(query.page ?? 1);
    if (!(perPage >= 1 && perPage <= 100) || !(page >= 1)) {
      return reply.code(400).send({ code: 'rest_invalid_param' });
    }
    const after = query.modified_after ? utc(query.modified_after) : Number.NEGATIVE_INFINITY;
    const orders = dataset.orders
      .filter((order) => utc(order.date_modified_gmt) > after)
      .sort((a, b) => (query.order === 'asc' ? a.id - b.id : b.id - a.id));
    return reply
      .header('X-WP-Total', orders.length)
      .header('X-WP-TotalPages', Math.ceil(orders.length / perPage))
      .send(orders.slice((page - 1) * perPage, page * perPage));
  });

  app.get('/v1/payments/search', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${options.accessToken}`) {
      return reply.code(401).send({ message: 'invalid access token', status: 401 });
    }
    const query = request.query as Query;
    const limit = Number(query.limit ?? 30);
    const offset = Number(query.offset ?? 0);
    const range = query.range === 'date_last_updated' ? 'date_last_updated' : 'date_created';
    const begin = query.begin_date ? Date.parse(query.begin_date) : Number.NEGATIVE_INFINITY;
    if (!(limit >= 1) || !(offset >= 0) || Number.isNaN(begin)) {
      return reply.code(400).send({ message: 'bad request', status: 400 });
    }
    const direction = query.criteria === 'asc' ? 1 : -1;
    const payments = dataset.payments
      .filter((payment) => Date.parse(payment[range]) >= begin)
      .sort((a, b) => direction * a.date_created.localeCompare(b.date_created));
    return {
      paging: { total: payments.length, limit, offset },
      results: payments.slice(offset, offset + limit),
    };
  });

  return app;
}

/** As datas `_gmt` do WooCommerce vêm sem fuso. */
function utc(value: string): number {
  return Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`);
}
