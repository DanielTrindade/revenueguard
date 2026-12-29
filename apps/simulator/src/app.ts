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

  // Só o simulador tem esta rota: é como o servidor confirma onde vai escrever.
  app.get('/__simulator', async () => ({ simulator: 'revenueguard' }));

  app.get('/wp-json/wc/v3/orders/:id', async (request, reply) => {
    if (request.headers.authorization !== basic) {
      return reply.code(401).send({ code: 'woocommerce_rest_cannot_view' });
    }
    const order = findOrder(request.params);
    return order ?? reply.code(404).send({ code: 'woocommerce_rest_shop_order_invalid_id' });
  });

  // Única escrita: `set_paid`, que como no WooCommerce não age em pedido que já teve baixa.
  app.put('/wp-json/wc/v3/orders/:id', async (request, reply) => {
    if (request.headers.authorization !== basic) {
      return reply.code(401).send({ code: 'woocommerce_rest_cannot_edit' });
    }
    const order = findOrder(request.params);
    if (!order) return reply.code(404).send({ code: 'woocommerce_rest_shop_order_invalid_id' });
    const body = request.body as { set_paid?: unknown; transaction_id?: unknown } | undefined;
    if (body?.set_paid !== true || typeof body.transaction_id !== 'string') {
      return reply.code(400).send({ code: 'rest_invalid_param' });
    }
    if (['pending', 'on-hold', 'failed', 'cancelled'].includes(order.status)) {
      const now = new Date().toISOString().slice(0, 19);
      order.status = 'processing';
      order.transaction_id = body.transaction_id;
      order.date_paid_gmt = now;
      order.date_modified_gmt = now;
    }
    return order;
  });

  app.get('/v1/payments/:id', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${options.accessToken}`) {
      return reply.code(401).send({ message: 'invalid access token', status: 401 });
    }
    const { id } = request.params as { id: string };
    const payment = dataset.payments.find((candidate) => String(candidate.id) === id);
    return payment ?? reply.code(404).send({ message: 'payment not found', status: 404 });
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

  function findOrder(params: unknown) {
    const { id } = params as { id: string };
    return dataset.orders.find((order) => String(order.id) === id);
  }
}

/** As datas `_gmt` do WooCommerce vêm sem fuso. */
function utc(value: string): number {
  return Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`);
}
