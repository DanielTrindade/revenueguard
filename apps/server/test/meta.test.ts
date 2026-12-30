import type { AddressInfo } from 'node:net';
import { buildSimulator, createDataset, type SimulatorOptions } from '@revenueguard/simulator';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import {
  fetchAdAccount,
  fetchCampaignSnapshots,
  MetaAccessError,
  type MetaConfig,
} from '../src/adapters/meta.ts';
import { addDays, dayIn } from '../src/domain/day.ts';

// Dados simulados.
const now = new Date('2026-12-29T12:00:00Z');
const range = { since: '2026-11-30', until: '2026-12-29' };
const account = {
  platform: 'meta',
  accountId: '999000111',
  currency: 'BRL',
  timezone: 'America/Sao_Paulo',
  simulated: true,
} as const;

let simulator: FastifyInstance | undefined;
let requests: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await simulator?.close();
  simulator = undefined;
});

async function start(
  options: Partial<SimulatorOptions> = {},
  accessToken = 'SIMULADO-meta',
): Promise<MetaConfig> {
  requests = [];
  simulator = buildSimulator({
    dataset: createDataset(now),
    consumerKey: 'ck',
    consumerSecret: 'cs',
    accessToken: 'token',
    ...options,
  });
  simulator.addHook('onRequest', async (request) => {
    requests.push(request.url);
  });
  await simulator.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`;
  return { url, accessToken, accountId: account.accountId, retryDelayMs: 1 };
}

test('lê moeda e fuso da conta e marca os dados como simulados', async () => {
  expect(await fetchAdAccount(await start())).toEqual(account);
});

test('segue o cursor em várias páginas, sem pôr o token na URL', async () => {
  const dataset = createDataset(now);
  // 105 linhas: mais de uma página de 100.
  const extra = dataset.meta.insights.flatMap((row) =>
    [1, 2].map((n) => ({ ...row, campaign_id: `${row.campaign_id}${n}` })),
  );
  dataset.meta.insights.push(...extra.slice(0, 63));
  const snapshots = await fetchCampaignSnapshots(await start({ dataset }), account, range);
  expect(snapshots).toHaveLength(105);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain('after=');
  expect(requests.join()).not.toContain('SIMULADO-meta');
});

test('converte gasto e só as compras do pixel na janela de 7 dias após o clique', async () => {
  const snapshots = await fetchCampaignSnapshots(await start(), account, range);
  const today = snapshots.filter((snapshot) => snapshot.day === range.until);
  expect(today[0]).toEqual({
    ...account,
    campaignId: '880001',
    campaignName: '[SIMULADO] Remarketing',
    day: '2026-12-29',
    attributionWindow: '7d_click',
    spendCents: 2_000,
    conversions: '1',
    conversionValueCents: 8_990,
  });
  // Sem a ação, a Meta quer dizer zero.
  expect(today[2]).toMatchObject({ conversions: '0', conversionValueCents: 0 });
});

test('pede uma linha por campanha e dia, na janela de 7 dias após o clique', async () => {
  await fetchCampaignSnapshots(await start(), account, range);
  const query = new URL(requests[0] ?? '', 'http://meta.test').searchParams;
  expect(Object.fromEntries(query)).toMatchObject({
    level: 'campaign',
    time_increment: '1',
    action_attribution_windows: '["7d_click"]',
    time_range: JSON.stringify(range),
  });
});

test.each(['level', 'time_increment', 'action_attribution_windows'])(
  'o simulador recusa consulta sem %s',
  async (missing) => {
    const { url, accessToken } = await start();
    const query = new URLSearchParams({
      level: 'campaign',
      time_increment: '1',
      action_attribution_windows: '["7d_click"]',
      time_range: JSON.stringify(range),
    });
    const get = () =>
      fetch(`${url}/v27.0/act_${account.accountId}/insights?${query}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
    expect((await get()).status).toBe(200);
    query.delete(missing);
    expect((await get()).status).toBe(400);
  },
);

test('insiste depois de um 429 e conclui', async () => {
  const config = await start({ metaRateLimited: 2 });
  expect(await fetchAdAccount(config)).toEqual(account);
  expect(requests).toHaveLength(3);
});

test('desiste do limite de taxa depois de quatro tentativas', async () => {
  const config = await start({ metaRateLimited: 10 });
  await expect(fetchAdAccount(config)).rejects.toThrow('limite de taxa, código 80000');
  expect(requests).toHaveLength(4);
});

test('token inválido falha de imediato, sem aparecer no erro', async () => {
  const config = await start({}, 'token-vencido');
  const error = await fetchAdAccount(config).catch((e: Error) => e);
  expect(error).toBeInstanceOf(MetaAccessError);
  expect(String(error)).toContain('código 190');
  expect(String(error)).not.toContain('token-vencido');
  expect(requests).toHaveLength(1);
});

const config: MetaConfig = {
  url: 'http://meta.test',
  accessToken: 'x',
  accountId: account.accountId,
  retryDelayMs: 1,
};
const respond = (body: () => unknown, status = 200) => {
  const fetch = vi.fn(async () => Response.json(body(), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

test.each([4, 17, 613, 80_004])('trata o código %i em HTTP 400 como limite', async (code) => {
  const fetch = respond(() => ({ error: { code } }), 400);
  await expect(fetchAdAccount(config)).rejects.toThrow('limite de taxa');
  expect(fetch).toHaveBeenCalledTimes(4);
});

test.each([10, 200])('o código %i é falta de permissão e não se repete', async (code) => {
  const fetch = respond(() => ({ error: { code } }), 400);
  await expect(fetchAdAccount(config)).rejects.toThrow(MetaAccessError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('fuso inválido é recusado sem aparecer no erro', async () => {
  respond(() => ({ currency: 'BRL', timezone_name: 'SEGREDO/Fuso' }));
  const error = await fetchAdAccount(config).catch((e: Error) => e);
  expect(String(error)).toBe('Error: Meta: conta sem fuso válido');
});

const row = {
  account_id: account.accountId,
  campaign_id: '1',
  campaign_name: 'c',
  spend: '1.50',
  date_start: range.until,
  date_stop: range.until,
};

test.each([
  ['outra conta', { account_id: '1' }],
  ['período de vários dias', { date_start: '2026-12-28' }],
  ['dia fora do pedido', { date_start: '2027-01-01', date_stop: '2027-01-01' }],
  ['gasto inválido', { spend: '-1' }],
])('recusa linha com %s', async (_name, change) => {
  respond(() => ({ data: [{ ...row, ...change }] }));
  await expect(fetchCampaignSnapshots(config, account, range)).rejects.toThrow(/Meta:|monetário/);
});

test('cursor repetido interrompe a paginação', async () => {
  respond(() => ({ data: [row], paging: { next: 'x', cursors: { after: 'a' } } }));
  await expect(fetchCampaignSnapshots(config, account, range)).rejects.toThrow('incompleta');
});

test('o dia segue o fuso da conta, não o UTC', () => {
  expect(dayIn('America/Sao_Paulo', new Date('2026-12-29T02:00:00Z'))).toBe('2026-12-28');
  expect(addDays('2026-12-29', -29)).toBe('2026-11-30');
});
