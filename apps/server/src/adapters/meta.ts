import { isTimeZone } from '../domain/day.ts';
import { toCents, toCentsRounded } from '../domain/money.ts';
import type { AdAccount, CampaignSnapshot } from '../domain/types.ts';
import { getJson, PermanentHttpError } from './http.ts';

export type MetaConfig = {
  url: string;
  accessToken: string;
  accountId: string;
  /** Espera inicial entre tentativas; só os testes mudam. */
  retryDelayMs?: number;
};

const VERSION = 'v27.0';
const PAGE_SIZE = 100;

/** Uma janela só: somar ou comparar janelas diferentes daria números sem sentido. */
export const ATTRIBUTION_WINDOW = '7d_click';

/**
 * Compra no site medida pelo pixel. A Meta devolve outros tipos de compra que se sobrepõem a este,
 * então nunca são somados.
 */
export const PURCHASE_ACTION = 'offsite_conversion.fb_pixel_purchase';

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
const TOKEN_CODES = new Set([102, 190]);

/** Token inválido ou sem permissão: repetir não resolve, alguém precisa agir. */
export class MetaAccessError extends PermanentHttpError {}

type Action = { action_type?: string } & Record<string, string | undefined>;

type RawInsight = {
  account_id?: string;
  campaign_id?: string;
  campaign_name?: string;
  spend?: string;
  actions?: Action[];
  action_values?: Action[];
  date_start?: string;
  date_stop?: string;
};

export async function fetchAdAccount(config: MetaConfig): Promise<AdAccount> {
  const url = endpoint(config, '');
  url.search = new URLSearchParams({ fields: 'currency,timezone_name' }).toString();
  const body = (await get(config, url)) as {
    currency?: unknown;
    timezone_name?: unknown;
    simulated?: unknown;
  };
  if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) {
    throw new Error('Meta: conta sem moeda válida');
  }
  if (typeof body.timezone_name !== 'string' || !isTimeZone(body.timezone_name)) {
    throw new Error('Meta: conta sem fuso válido');
  }
  return {
    platform: 'meta',
    accountId: config.accountId,
    currency: body.currency,
    timezone: body.timezone_name,
    simulated: body.simulated === true,
  };
}

/** Um registro por campanha e dia, de `since` a `until` (datas no fuso da conta). */
export async function fetchCampaignSnapshots(
  config: MetaConfig,
  account: AdAccount,
  { since, until }: { since: string; until: string },
): Promise<CampaignSnapshot[]> {
  // A chave evita repetir uma linha que mudou de página durante a coleta.
  const snapshots = new Map<string, CampaignSnapshot>();
  const cursors = new Set<string>();
  const url = endpoint(config, '/insights');
  const query = new URLSearchParams({
    level: 'campaign',
    fields: 'account_id,campaign_id,campaign_name,spend,actions,action_values',
    time_range: JSON.stringify({ since, until }),
    time_increment: '1',
    action_attribution_windows: JSON.stringify([ATTRIBUTION_WINDOW]),
    limit: String(PAGE_SIZE),
  });
  for (;;) {
    url.search = query.toString();
    const body = (await get(config, url)) as {
      data?: RawInsight[];
      paging?: { cursors?: { after?: string }; next?: string };
    };
    if (!Array.isArray(body.data)) throw new Error('Meta: resposta inesperada em insights');
    for (const raw of body.data) {
      const snapshot = toSnapshot(raw, account);
      if (snapshot.day < since || snapshot.day > until) {
        throw new Error('Meta: dia fora do período pedido');
      }
      snapshots.set(`${snapshot.campaignId}:${snapshot.day}`, snapshot);
    }
    if (!body.paging?.next) return [...snapshots.values()];
    // Só o cursor é reaproveitado: a URL de `next` pode levar o token e apontar para outro lugar.
    const after = body.paging.cursors?.after;
    if (!after || cursors.has(after)) throw new Error('Meta: paginação incompleta');
    cursors.add(after);
    query.set('after', after);
  }
}

function endpoint(config: MetaConfig, path: string): URL {
  return new URL(`/${VERSION}/act_${config.accountId}${path}`, config.url);
}

function get(config: MetaConfig, url: URL): Promise<unknown> {
  return getJson(url, `Bearer ${config.accessToken}`, {
    baseDelayMs: config.retryDelayMs,
    classify: classifyError,
  });
}

/** A Meta explica o erro em `error.code`, muitas vezes com status 400. Sem a mensagem dela. */
function classifyError(status: number, body: unknown): string | MetaAccessError | undefined {
  const error = (body as { error?: { code?: unknown; is_transient?: unknown } } | undefined)?.error;
  const code = typeof error?.code === 'number' ? error.code : undefined;
  if (code !== undefined) {
    if (TOKEN_CODES.has(code)) {
      return new MetaAccessError(`Meta: token inválido ou expirado (código ${code})`);
    }
    if (code === 3 || code === 10 || (code >= 200 && code <= 299)) {
      return new MetaAccessError(`Meta: token sem permissão de leitura (código ${code})`);
    }
    if (RATE_LIMIT_CODES.has(code) || (code >= 80_000 && code <= 80_014)) {
      return `limite de taxa, código ${code}`;
    }
    if (error?.is_transient === true) return `falha temporária, código ${code}`;
  }
  if (status === 401) return new MetaAccessError('Meta: token recusado (HTTP 401)');
  return undefined;
}

/** Guarda só totais por campanha: a resposta não identifica compradores. */
function toSnapshot(raw: RawInsight, account: AdAccount): CampaignSnapshot {
  if (
    raw.account_id !== account.accountId ||
    !raw.campaign_id ||
    typeof raw.campaign_name !== 'string' ||
    typeof raw.spend !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(raw.date_start ?? '') ||
    raw.date_start !== raw.date_stop
  ) {
    throw new Error('Meta: linha inesperada em insights');
  }
  const conversions = purchases(raw.actions);
  if (!/^\d+(\.\d+)?$/.test(conversions)) throw new Error('Meta: contagem de conversões inválida');
  return {
    ...account,
    campaignId: raw.campaign_id,
    campaignName: raw.campaign_name,
    day: raw.date_start as string,
    attributionWindow: ATTRIBUTION_WINDOW,
    spendCents: toCents(raw.spend),
    conversions,
    // O valor atribuído é estimativa da plataforma e pode vir com mais de duas casas.
    conversionValueCents: toCentsRounded(purchases(raw.action_values)),
  };
}

/** A Meta omite o que é zero: sem a ação, ou sem a janela nela, não houve compra atribuída. */
function purchases(actions: Action[] | undefined): string {
  const action = actions?.find((candidate) => candidate.action_type === PURCHASE_ACTION);
  return action?.[ATTRIBUTION_WINDOW] ?? '0';
}
