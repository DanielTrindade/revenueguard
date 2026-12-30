import type { AddressInfo } from 'node:net';
import {
  buildSimulator,
  createDataset,
  GOOGLE_SIMULATED,
  type SimulatorOptions,
} from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import {
  GoogleAdsAccessError,
  type GoogleAdsConfig,
  openGoogleAds,
} from '../src/adapters/google-ads.ts';

// Dados simulados.
const now = new Date('2026-12-29T12:00:00Z');
const range = { since: '2026-10-01', until: '2026-12-29' };
const account = {
  platform: 'google',
  accountId: '1112223333',
  currency: 'BRL',
  timezone: 'America/Sao_Paulo',
  simulated: true,
} as const;
const credentials = {
  clientId: GOOGLE_SIMULATED.clientId,
  clientSecret: GOOGLE_SIMULATED.clientSecret,
  refreshToken: GOOGLE_SIMULATED.refreshToken,
  customerId: account.accountId,
  retryDelayMs: 1,
};

let simulator: FastifyInstance | undefined;
let requests: { url: string; loginCustomerId: unknown; body: unknown }[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await simulator?.close();
  simulator = undefined;
});

async function start(options: Partial<SimulatorOptions> = {}): Promise<GoogleAdsConfig> {
  requests = [];
  simulator = buildSimulator({
    dataset: createDataset(now),
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
    ...options,
  });
  simulator.addHook('preHandler', async (request) => {
    requests.push({
      url: request.url,
      loginCustomerId: request.headers['login-customer-id'],
      body: request.body,
    });
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  return { ...credentials, url, tokenUrl: `${url}/token` };
}

const collect = async (config: GoogleAdsConfig) => (await openGoogleAds(config)).snapshots(range);

test('lê moeda e fuso da conta e marca os dados como simulados', async () => {
  expect((await openGoogleAds(await start())).account).toEqual(account);
});

test('junta gasto e compras por campanha e dia', async () => {
  const snapshots = await collect(await start());
  expect(snapshots).toHaveLength(270);
  const today = snapshots.filter((snapshot) => snapshot.day === range.until);
  expect(today[0]).toEqual({
    ...account,
    campaignId: '770001',
    campaignName: '[SIMULADO] Pesquisa da marca',
    day: range.until,
    attributionWindow: 'conversion_action',
    spendCents: 1_800,
    conversions: '1',
    conversionValueCents: 7_990,
  });
  expect(today[1]).toMatchObject({ conversions: '1.5', conversionValueCents: 11_985 });
  // Sem linha na consulta de compras.
  expect(today[2]).toMatchObject({ spendCents: 4_200, conversions: '0', conversionValueCents: 0 });
});

test('pede só compras na consulta de conversões, sem credenciais na URL', async () => {
  await collect(await start());
  const queries = requests.map((request) => (request.body as { query?: string }).query ?? '');
  expect(queries.filter((query) => query.includes("= 'PURCHASE'"))).toHaveLength(1);
  expect(queries.join()).toContain(`BETWEEN '${range.since}' AND '${range.until}'`);
  expect(requests.map((request) => request.url).join()).not.toContain('SIMULADO');
});

test('segue o token de página e envia a conta de administrador', async () => {
  const config = await start({ googlePageSize: 10 });
  expect(await collect({ ...config, loginCustomerId: '999' })).toHaveLength(270);
  // Token, conta, 27 páginas de gasto e 18 de compras.
  expect(requests).toHaveLength(47);
  expect(requests.slice(1).every((request) => request.loginCustomerId === '999')).toBe(true);
});

test('período sem linhas devolve lista vazia', async () => {
  const dataset = createDataset(now);
  dataset.google.rows = [];
  expect(await collect(await start({ dataset }))).toEqual([]);
});

test('insiste depois de um 429 e conclui', async () => {
  const config = await start({ googleRateLimited: 2 });
  expect((await openGoogleAds(config)).account).toEqual(account);
});

test('desiste do limite de taxa depois de quatro tentativas', async () => {
  const config = await start({ googleRateLimited: 10 });
  await expect(openGoogleAds(config)).rejects.toThrow('HTTP 429 após 4 tentativas');
});

test.each([
  ['refresh token revogado', { refreshToken: 'SEGREDO-refresh' }, 'invalid_grant'],
  ['segredo errado', { clientSecret: 'SEGREDO-client' }, 'cliente OAuth recusado'],
  ['conta sem acesso', { customerId: '5' }, 'HTTP 403'],
])('%s falha de imediato, sem credencial no erro', async (_name, change, message) => {
  const config = await start();
  const error = await openGoogleAds({ ...config, ...change }).catch((e: Error) => e);
  expect(error).toBeInstanceOf(GoogleAdsAccessError);
  expect(String(error)).toContain(message);
  expect(String(error)).not.toMatch(/SEGREDO|SIMULADO/);
});

const config: GoogleAdsConfig = {
  ...credentials,
  url: 'http://google.test',
  tokenUrl: 'http://google.test/token',
};
const customer = { customer: { currencyCode: 'BRL', timeZone: 'America/Sao_Paulo' } };
const row = {
  campaign: {
    resourceName: `customers/${account.accountId}/campaigns/1`,
    id: '1',
    name: 'c',
  },
  segments: { date: range.until },
};

/** Responde o token, a conta e então as consultas de gasto e de compras. */
function respond(cost: unknown, purchase: unknown = { fieldMask: 'm' }) {
  const bodies = [{ access_token: 'x' }, { results: [customer] }, cost, purchase];
  const fetch = vi.fn(async () => Response.json(bodies.shift()));
  vi.stubGlobal('fetch', fetch);
}
const costRow = (costMicros: unknown) => ({ results: [{ ...row, metrics: { costMicros } }] });
const purchaseRow = (metrics: object) => ({ results: [{ ...row, metrics }] });

test.each([
  ['4999', 0],
  ['5000', 1],
  ['12344999', 1_234],
  ['12345000', 1_235],
])('arredonda %s micros para %i centavos', async (micros, cents) => {
  respond(costRow(micros));
  expect((await collect(config))[0]?.spendCents).toBe(cents);
});

test('compra sem gasto entra com zero, com valor arredondado e fração preservada', async () => {
  respond(
    { fieldMask: 'm' },
    purchaseRow({ conversions: 0.3333333333, conversionsValue: 89.899999999 }),
  );
  expect(await collect(config)).toMatchObject([
    { spendCents: 0, conversions: '0.333333', conversionValueCents: 8_990, simulated: false },
  ]);
});

test.each([
  ['custo negativo', costRow('-1')],
  ['custo como número', costRow(10_000)],
  ['custo acima do inteiro seguro', costRow('900719925474099200000')],
  ['outra conta', { results: [{ ...row, campaign: { ...row.campaign, resourceName: 'x' } }] }],
  ['dia fora do pedido', { results: [{ ...row, segments: { date: '2027-01-01' } }] }],
  ['resposta sem formato de consulta', {}],
])('recusa %s', async (_name, body) => {
  respond(body);
  await expect(collect(config)).rejects.toThrow(/Google Ads:|monetário/);
});

test.each([
  [1.0049999, 100],
  [1.005, 101],
  [0.00499999999, 0],
  [0.005, 1],
  [1e-7, 0],
  [1.5e-7, 0],
])('arredonda o valor atribuído %s uma só vez: %i centavos', async (conversionsValue, cents) => {
  respond({ fieldMask: 'm' }, purchaseRow({ conversionsValue }));
  expect((await collect(config))[0]?.conversionValueCents).toBe(cents);
});

test('contagem minúscula não vira notação científica', async () => {
  respond({ fieldMask: 'm' }, purchaseRow({ conversions: 1e-7 }));
  expect((await collect(config))[0]?.conversions).toBe('0');
});

test.each([{ conversions: -1 }, { conversions: 'SEGREDO' }, { conversionsValue: 1e20 }])(
  'recusa a métrica %o sem repeti-la',
  async (metrics) => {
    respond({ fieldMask: 'm' }, purchaseRow(metrics));
    await expect(collect(config)).rejects.toThrow('Google Ads: métrica inválida');
  },
);

test('token de página repetido interrompe a paginação', async () => {
  const page = { ...costRow('1'), nextPageToken: 'a' };
  respond(page, page);
  await expect(collect(config)).rejects.toThrow('paginação incompleta');
});

test('HTTP 401 na consulta é falha de acesso e não se repete', async () => {
  const fetch = vi.fn(async (url: URL) =>
    url.pathname === '/token'
      ? Response.json({ access_token: 'x' })
      : Response.json({ error: { message: 'SEGREDO' } }, { status: 401 }),
  );
  vi.stubGlobal('fetch', fetch);
  const error = await openGoogleAds(config).catch((e: Error) => e);
  expect(error).toBeInstanceOf(GoogleAdsAccessError);
  expect(String(error)).toContain('HTTP 401');
  expect(String(error)).not.toContain('SEGREDO');
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('fuso inválido é recusado sem aparecer no erro', async () => {
  const bodies = [
    { access_token: 'x' },
    { results: [{ customer: { currencyCode: 'BRL', timeZone: 'SEGREDO/Fuso' } }] },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(bodies.shift())),
  );
  const error = await openGoogleAds(config).catch((e: Error) => e);
  expect(String(error)).toBe('Error: Google Ads: conta sem fuso válido');
});

test('resposta que não é JSON não é citada no erro', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('SEGREDO no corpo')),
  );
  const error = await openGoogleAds(config).catch((e: Error) => e);
  expect(String(error)).toContain('não é JSON válido');
  expect(String(error)).not.toContain('SEGREDO');
});

test('redirecionamento é recusado sem reenviar o segredo', async () => {
  const hits: string[] = [];
  simulator = (await import('fastify')).default();
  simulator.all('/*', async (request, reply) => {
    hits.push(request.url);
    return reply.redirect('/outro', 307);
  });
  simulator.addContentTypeParser('*', (_request, _payload, done) => done(null));
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  await expect(openGoogleAds({ ...config, url, tokenUrl: `${url}/token` })).rejects.toThrow(
    'redirecionamento recusado',
  );
  expect(hits).toEqual(['/token']);
});
