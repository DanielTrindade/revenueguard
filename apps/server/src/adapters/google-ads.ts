import { isTimeZone } from '../domain/day.ts';
import { microsToCents, toCentsRounded } from '../domain/money.ts';
import type { AdAccount, CampaignSnapshot } from '../domain/types.ts';
import { PermanentHttpError, postJson } from './http.ts';

export type GoogleAdsConfig = {
  url: string;
  /** Endereço da troca do refresh token pelo token de acesso. */
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  customerId: string;
  /** Conta de administrador pela qual o acesso passa. */
  loginCustomerId?: string;
  /** Espera inicial entre tentativas; só os testes mudam. */
  retryDelayMs?: number;
};

const VERSION = 'v26';

/** A API não recebe a janela na consulta: vale a de cada ação de conversão da conta. */
export const GOOGLE_ATTRIBUTION_WINDOW = 'conversion_action';

/** Credencial ou permissão recusada: repetir não resolve, alguém precisa agir. */
export class GoogleAdsAccessError extends PermanentHttpError {}

type Range = { since: string; until: string };

type RawRow = {
  campaign?: { resourceName?: unknown; id?: unknown; name?: unknown };
  segments?: { date?: unknown };
  metrics?: { costMicros?: unknown; conversions?: unknown; conversionsValue?: unknown };
  customer?: { currencyCode?: unknown; timeZone?: unknown };
};

type Page = {
  results?: RawRow[];
  nextPageToken?: unknown;
  fieldMask?: unknown;
  simulated?: unknown;
};

/** Obtém o token de acesso e lê a conta. O token vale para a coleta que se segue. */
export async function openGoogleAds(config: GoogleAdsConfig): Promise<{
  account: AdAccount;
  snapshots: (range: Range) => Promise<CampaignSnapshot[]>;
}> {
  const token = await fetchAccessToken(config);
  const account = await fetchAccount(config, token);
  return { account, snapshots: (range) => fetchSnapshots(config, token, account, range) };
}

async function fetchAccessToken(config: GoogleAdsConfig): Promise<string> {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: config.refreshToken,
  });
  const body = (await postJson(
    new URL(config.tokenUrl),
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() },
    { baseDelayMs: config.retryDelayMs, classify: classifyTokenError },
  )) as { access_token?: unknown } | null;
  if (typeof body?.access_token !== 'string' || !body.access_token) {
    throw new Error('Google Ads: resposta sem token de acesso');
  }
  return body.access_token;
}

// Só textos fixos: nada do que a resposta trouxe vai para a mensagem.
function classifyTokenError(status: number, body: unknown): GoogleAdsAccessError | undefined {
  const error = (body as { error?: unknown } | null | undefined)?.error;
  if (error === 'invalid_grant') {
    return new GoogleAdsAccessError('Google Ads: autorização expirada ou revogada (invalid_grant)');
  }
  if (error === 'invalid_client' || status === 401) {
    return new GoogleAdsAccessError('Google Ads: cliente OAuth recusado');
  }
  return undefined;
}

function classifyApiError(status: number): GoogleAdsAccessError | undefined {
  if (status === 401) {
    return new GoogleAdsAccessError('Google Ads: token de acesso recusado (HTTP 401)');
  }
  if (status === 403) {
    return new GoogleAdsAccessError('Google Ads: sem permissão de leitura (HTTP 403)');
  }
  return undefined;
}

/** Todas as páginas de uma consulta GAQL. */
async function search(
  config: GoogleAdsConfig,
  token: string,
  query: string,
): Promise<{ rows: RawRow[]; simulated: boolean }> {
  const url = new URL(`/${VERSION}/customers/${config.customerId}/googleAds:search`, config.url);
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    ...(config.loginCustomerId && { 'login-customer-id': config.loginCustomerId }),
  };
  const rows: RawRow[] = [];
  const tokens = new Set<string>();
  let pageToken: string | undefined;
  let simulated = false;
  for (;;) {
    const page = (await postJson(
      url,
      { headers, body: JSON.stringify({ query, pageToken }) },
      { baseDelayMs: config.retryDelayMs, classify: classifyApiError },
    )) as Page | null;
    // Sem linhas, `results` não vem. `fieldMask` distingue isso de uma resposta qualquer, que
    // apagaria o período já gravado.
    const results = page?.results ?? (typeof page?.fieldMask === 'string' ? [] : undefined);
    if (!Array.isArray(results)) throw new Error('Google Ads: resposta inesperada na consulta');
    rows.push(...results);
    simulated ||= page?.simulated === true;
    const next = page?.nextPageToken;
    if (!next) return { rows, simulated };
    if (typeof next !== 'string' || tokens.has(next)) {
      throw new Error('Google Ads: paginação incompleta');
    }
    tokens.add(next);
    pageToken = next;
  }
}

async function fetchAccount(config: GoogleAdsConfig, token: string): Promise<AdAccount> {
  const { rows, simulated } = await search(
    config,
    token,
    'SELECT customer.currency_code, customer.time_zone FROM customer LIMIT 1',
  );
  const { currencyCode, timeZone } = rows[0]?.customer ?? {};
  if (typeof currencyCode !== 'string' || !/^[A-Z]{3}$/.test(currencyCode)) {
    throw new Error('Google Ads: conta sem moeda válida');
  }
  if (typeof timeZone !== 'string' || !isTimeZone(timeZone)) {
    throw new Error('Google Ads: conta sem fuso válido');
  }
  return {
    platform: 'google',
    accountId: config.customerId,
    currency: currencyCode,
    timezone: timeZone,
    simulated,
  };
}

/**
 * Um registro por campanha e dia. O gasto e as compras vêm de consultas separadas, porque
 * segmentar por categoria de conversão não combina com custo.
 */
async function fetchSnapshots(
  config: GoogleAdsConfig,
  token: string,
  account: AdAccount,
  range: Range,
): Promise<CampaignSnapshot[]> {
  const during = `segments.date BETWEEN '${range.since}' AND '${range.until}'`;
  const order = 'ORDER BY segments.date, campaign.id';
  const costs = await search(
    config,
    token,
    `SELECT campaign.id, campaign.name, segments.date, metrics.cost_micros
     FROM campaign WHERE ${during} ${order}`,
  );
  const purchases = await search(
    config,
    token,
    `SELECT campaign.id, campaign.name, segments.date, segments.conversion_action_category,
       metrics.conversions, metrics.conversions_value
     FROM campaign
     WHERE ${during} AND segments.conversion_action_category = 'PURCHASE' ${order}`,
  );

  // A chave junta as duas consultas e evita repetir uma linha que mudou de página.
  const snapshots = new Map<string, CampaignSnapshot>();
  const merge = (raw: RawRow, values: Partial<CampaignSnapshot>) => {
    const row = identify(raw, account, range);
    const key = `${row.campaignId}:${row.day}`;
    snapshots.set(key, {
      ...account,
      attributionWindow: GOOGLE_ATTRIBUTION_WINDOW,
      spendCents: 0,
      conversions: '0',
      conversionValueCents: 0,
      ...snapshots.get(key),
      ...row,
      ...values,
    });
  };
  // A API pode omitir uma métrica zerada.
  for (const raw of costs.rows) {
    const micros = raw.metrics?.costMicros ?? '0';
    // int64 chega como texto; um número já poderia ter perdido precisão.
    if (typeof micros !== 'string') throw new Error('Google Ads: custo em formato inesperado');
    merge(raw, { spendCents: microsToCents(micros) });
  }
  for (const raw of purchases.rows) {
    merge(raw, {
      // Até 6 casas, só para a contagem.
      conversions: plainDecimal(Number(metric(raw.metrics?.conversions).toFixed(6))),
      // O valor atribuído é estimativa da plataforma, em unidades da moeda com casas livres.
      // Todas as casas seguem até aqui: arredondar antes subiria 1.0049999 para 101 centavos.
      conversionValueCents: toCentsRounded(plainDecimal(metric(raw.metrics?.conversionsValue))),
    });
  }
  return [...snapshots.values()];
}

/** Campanha e dia de uma linha, conferidos contra a conta e o período pedidos. */
function identify(raw: RawRow, account: AdAccount, { since, until }: Range) {
  const { id, name, resourceName } = raw.campaign ?? {};
  const day = raw.segments?.date;
  if (
    typeof id !== 'string' ||
    !/^\d+$/.test(id) ||
    typeof name !== 'string' ||
    resourceName !== `customers/${account.accountId}/campaigns/${id}` ||
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day)
  ) {
    throw new Error('Google Ads: linha inesperada na consulta');
  }
  if (day < since || day > until) throw new Error('Google Ads: dia fora do período pedido');
  return { campaignId: id, campaignName: name, day };
}

function metric(value: unknown = 0): number {
  if (typeof value !== 'number' || !(value >= 0 && value <= Number.MAX_SAFE_INTEGER)) {
    throw new Error('Google Ads: métrica inválida');
  }
  return value;
}

/** Os mesmos dígitos de `String`, sem a notação científica que ele usa abaixo de 0,000001. */
function plainDecimal(value: number): string {
  return String(value).replace(
    /^(\d)(?:\.(\d+))?e-(\d+)$/,
    (_, first: string, rest: string = '', exponent: string) =>
      `0.${'0'.repeat(Number(exponent) - 1)}${first}${rest}`,
  );
}
