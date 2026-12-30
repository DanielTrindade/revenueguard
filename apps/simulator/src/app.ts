import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { type Dataset, decimal, type GoogleAdsRow, type MetaInsight } from './dataset.ts';

export type SimulatorOptions = {
  dataset: Dataset;
  consumerKey: string;
  consumerSecret: string;
  accessToken: string;
  /** Token da Meta simulada. */
  metaAccessToken?: string;
  /** Quantas chamadas à Meta simulada respondem 429 antes de funcionar. */
  metaRateLimited?: number;
  /** Quantas consultas ao Google Ads simulado respondem 429 antes de funcionar. */
  googleRateLimited?: number;
  /** Linhas por página do Google Ads simulado; a API real usa 10.000. */
  googlePageSize?: number;
};

type Query = Record<string, string | undefined>;

/** Imita só os trechos do WooCommerce, do Mercado Pago, da Meta e do Google Ads que o RevenueGuard consome. */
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

  // Única escrita: `set_paid`, que não age em pedido que já teve baixa, nem no cancelado depois
  // dela. Difere de um WooCommerce real: docs/correcao-no-simulador.md.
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
    const neverSettled = order.status === 'cancelled' && !order.transaction_id;
    if (neverSettled || ['pending', 'on-hold', 'failed'].includes(order.status)) {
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

  let rateLimited = options.metaRateLimited ?? 0;
  const metaToken = options.metaAccessToken ?? 'SIMULADO-meta';

  /** Recusa como a Marketing API. Toda resposta daqui diz que é simulada. */
  const refuseMeta = (authorization: string | undefined, reply: FastifyReply) => {
    reply.header('x-simulated', 'true');
    const refuse = (status: number, code: number, message: string) => {
      reply.code(status).send({
        simulated: true,
        error: { code, type: 'OAuthException', message: `[SIMULADO] ${message}` },
      });
      return true;
    };
    if (authorization !== `Bearer ${metaToken}`) {
      return refuse(400, 190, 'Invalid OAuth access token');
    }
    if (rateLimited > 0) {
      rateLimited--;
      return refuse(429, 80_000, 'Too many calls to this ad-account');
    }
    return false;
  };

  app.get('/:version/:account', async (request, reply) => {
    if (refuseMeta(request.headers.authorization, reply)) return reply;
    const { account } = dataset.meta;
    if ((request.params as { account: string }).account !== `act_${account.id}`) {
      return reply.code(400).send({ simulated: true, error: { code: 100 } });
    }
    return { simulated: true, ...account };
  });

  app.get('/:version/:account/insights', async (request, reply) => {
    if (refuseMeta(request.headers.authorization, reply)) return reply;
    const query = request.query as Query;
    const { account, insights } = dataset.meta;
    const limit = Number(query.limit ?? 25);
    const offset = query.after ? Number(Buffer.from(query.after, 'base64url').toString()) : 0;
    const range = JSON.parse(query.time_range ?? 'null') as { since: string; until: string } | null;
    const known = (request.params as { account: string }).account === `act_${account.id}`;
    const windows = JSON.parse(query.action_attribution_windows ?? '[]') as string[];
    // O simulador só tem linhas por campanha e dia, e exige que a consulta peça exatamente isso.
    const daily = query.level === 'campaign' && query.time_increment === '1';
    if (!known || !daily || windows.length === 0 || !range || !(limit >= 1) || !(offset >= 0)) {
      return reply.code(400).send({ simulated: true, error: { code: 100 } });
    }
    // Como na Meta, cada ação traz `value` e só as janelas pedidas.
    const only = (actions: MetaInsight['actions']) =>
      actions?.map((action) =>
        Object.fromEntries(
          Object.entries(action).filter(([key]) =>
            ['action_type', 'value', ...windows].includes(key),
          ),
        ),
      );
    const rows = insights.filter(
      (row) => row.date_start >= range.since && row.date_stop <= range.until,
    );
    const end = offset + limit;
    const after = Buffer.from(String(end)).toString('base64url');
    return {
      simulated: true,
      data: rows.slice(offset, end).map((row) => ({
        ...row,
        ...(row.actions && { actions: only(row.actions) }),
        ...(row.action_values && { action_values: only(row.action_values) }),
      })),
      paging: {
        cursors: { after },
        ...(end < rows.length && { next: `/simulado?after=${after}` }),
      },
    };
  });

  registerGoogle(app, options);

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

/** Credenciais fictícias do Google Ads simulado, as mesmas do `.env.example`. */
export const GOOGLE_SIMULATED = {
  clientId: 'SIMULADO-google-client',
  clientSecret: 'SIMULADO-google-secret',
  refreshToken: 'SIMULADO-google-refresh',
  accessToken: 'SIMULADO-google-access',
};

/** Troca do refresh token e a consulta GAQL, só nas formas que o coletor usa. */
function registerGoogle(app: FastifyInstance, options: SimulatorOptions) {
  const { google } = options.dataset;
  const pageSize = options.googlePageSize ?? 10_000;
  let rateLimited = options.googleRateLimited ?? 0;

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );

  app.post('/token', async (request, reply) => {
    reply.header('x-simulated', 'true');
    const form = (request.body ?? {}) as Query;
    if (
      form.client_id !== GOOGLE_SIMULATED.clientId ||
      form.client_secret !== GOOGLE_SIMULATED.clientSecret
    ) {
      return reply.code(401).send({ simulated: true, error: 'invalid_client' });
    }
    if (
      form.grant_type !== 'refresh_token' ||
      form.refresh_token !== GOOGLE_SIMULATED.refreshToken
    ) {
      return reply.code(400).send({ simulated: true, error: 'invalid_grant' });
    }
    return {
      simulated: true,
      access_token: GOOGLE_SIMULATED.accessToken,
      expires_in: 3599,
      token_type: 'Bearer',
    };
  });

  // `::` é um dois-pontos literal no roteador do Fastify.
  app.post('/:version/customers/:customerId/googleAds::search', async (request, reply) => {
    reply.header('x-simulated', 'true');
    const refuse = (code: number, status: string) =>
      reply.code(code).send({
        simulated: true,
        error: { code, status, message: '[SIMULADO] consulta recusada' },
      });
    if (request.headers.authorization !== `Bearer ${GOOGLE_SIMULATED.accessToken}`) {
      return refuse(401, 'UNAUTHENTICATED');
    }
    if ((request.params as { customerId: string }).customerId !== google.account.customerId) {
      return refuse(403, 'PERMISSION_DENIED');
    }
    if (rateLimited > 0) {
      rateLimited--;
      return refuse(429, 'RESOURCE_EXHAUSTED');
    }
    const { query = '', pageToken } = (request.body ?? {}) as Query;

    if (/FROM customer\b/.test(query)) {
      const { currencyCode, timeZone } = google.account;
      return {
        simulated: true,
        results: [{ customer: { currencyCode, timeZone } }],
        fieldMask: 'customer.currencyCode,customer.timeZone',
      };
    }

    const range = /segments\.date BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(query);
    const cost = query.includes('metrics.cost_micros');
    const purchases = query.includes("segments.conversion_action_category = 'PURCHASE'");
    // Como na API, gasto não se segmenta por categoria de conversão: são duas consultas.
    if (!/FROM campaign\b/.test(query) || !range || cost === purchases) {
      return refuse(400, 'INVALID_ARGUMENT');
    }
    const [, since = '', until = ''] = range;
    // Como na API, linhas com todas as métricas zeradas não vêm.
    const rows = google.rows.filter(
      (row) =>
        row.day >= since &&
        row.day <= until &&
        (cost ? row.costCents > 0 : row.conversions > 0 || row.conversionValueCents > 0),
    );
    const offset = pageToken ? Number(Buffer.from(pageToken, 'base64url').toString()) : 0;
    const end = offset + pageSize;
    const page = rows.slice(offset, end);
    return {
      simulated: true,
      // A API omite listas vazias.
      ...(page.length > 0 && { results: page.map((row) => toGoogleRow(google, row, cost)) }),
      ...(end < rows.length && { nextPageToken: Buffer.from(String(end)).toString('base64url') }),
      fieldMask: cost
        ? 'campaign.id,campaign.name,segments.date,metrics.costMicros'
        : 'campaign.id,campaign.name,segments.date,metrics.conversions,metrics.conversionsValue',
    };
  });
}

function toGoogleRow(google: Dataset['google'], row: GoogleAdsRow, cost: boolean) {
  return {
    campaign: {
      resourceName: `customers/${google.account.customerId}/campaigns/${row.campaignId}`,
      id: row.campaignId,
      name: row.campaignName,
    },
    // Como na API: int64 em texto; micros são milionésimos, ou seja, centavos × 10.000.
    metrics: cost
      ? { costMicros: String(BigInt(row.costCents) * 10_000n) }
      : {
          conversions: row.conversions,
          conversionsValue: Number(decimal(row.conversionValueCents)),
        },
    segments: {
      date: row.day,
      ...(!cost && { conversionActionCategory: 'PURCHASE' }),
    },
  };
}
