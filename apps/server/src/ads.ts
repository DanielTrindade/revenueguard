import type { Pool } from 'pg';
import { type GoogleAdsConfig, openGoogleAds } from './adapters/google-ads.ts';
import { fetchAdAccount, fetchCampaignSnapshots, type MetaConfig } from './adapters/meta.ts';
import { SourceError } from './cycle.ts';
import { transaction } from './db/pool.ts';
import { addDays, dayIn } from './domain/day.ts';
import type { AdAccount, CampaignSnapshot } from './domain/types.ts';
import { ingestSnapshot } from './ingest.ts';

type Range = { since: string; until: string };

/** Uma conta de anúncios a coletar, de qualquer plataforma. */
export type AdsSource = {
  platform: AdAccount['platform'];
  accountId: string;
  /** Dias recoletados, contando hoje: a plataforma ainda revisa os números deles. */
  days: number;
  open: () => Promise<{
    account: AdAccount;
    snapshots: (range: Range) => Promise<CampaignSnapshot[]>;
  }>;
};

/** Maior janela de conversão após o clique que o Google Ads permite. */
const GOOGLE_MAX_WINDOW_DAYS = 90;

export function metaSource(config: MetaConfig): AdsSource {
  return {
    platform: 'meta',
    accountId: config.accountId,
    // A Meta revisa números por até 28 dias.
    days: 30,
    open: async () => {
      const account = await fetchAdAccount(config);
      return { account, snapshots: (range) => fetchCampaignSnapshots(config, account, range) };
    },
  };
}

export function googleSource(config: GoogleAdsConfig): AdsSource {
  return {
    platform: 'google',
    accountId: config.customerId,
    // A conversão entra no dia do clique. A folga de 7 dias relê esse dia depois de fechada a
    // janela, mesmo que algumas coletas falhem (o período conta hoje, então 90 não bastaria).
    days: GOOGLE_MAX_WINDOW_DAYS + 7,
    open: () => openGoogleAds(config),
  };
}

export type AdsSummary = {
  platform: AdAccount['platform'];
  snapshots: number;
  since: string;
  until: string;
};

const INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Uma vez por dia, recoleta os últimos dias de anúncios e substitui o período inteiro, para que
 * uma linha que a plataforma deixou de informar não sobre. Devolve `null` se não estiver na hora
 * ou se outra coleta estiver em andamento.
 */
export async function runAdsCycle(
  pool: Pool,
  ads: AdsSource,
  now: Date = new Date(),
): Promise<AdsSummary | null> {
  const source = `${ads.platform}:${ads.accountId}`;
  const client = await pool.connect();
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('revenueguard:ads')) AS locked",
    );
    locked = rows[0]?.locked ?? false;
    if (!locked) return null;

    const cursor = await client.query<{ synced_until: Date }>(
      'SELECT synced_until FROM sync_cursors WHERE source = $1',
      [source],
    );
    const last = cursor.rows[0]?.synced_until;
    if (last && now.getTime() - last.getTime() < INTERVAL_MS) return null;

    // Todas as páginas antes de gravar: uma falha no meio não deixa o período pela metade.
    const { account, range, snapshots } = await (async () => {
      const { account, snapshots: fetchRange } = await ads.open();
      const until = dayIn(account.timezone, now);
      const range = { since: addDays(until, 1 - ads.days), until };
      const snapshots = await fetchRange(range);
      return { account, range, snapshots };
    })().catch((error: Error) => {
      throw new SourceError(error.message, { cause: error });
    });

    await transaction(client, async () => {
      await client.query(
        `DELETE FROM campaign_snapshots
         WHERE platform = $1 AND account_id = $2 AND day BETWEEN $3 AND $4`,
        [account.platform, account.accountId, range.since, range.until],
      );
      for (const snapshot of snapshots) await ingestSnapshot(client, snapshot, now);
      await client.query(
        `INSERT INTO sync_cursors (source, synced_until) VALUES ($1, $2)
         ON CONFLICT (source) DO UPDATE SET synced_until = excluded.synced_until`,
        [source, now],
      );
    });
    return { platform: ads.platform, snapshots: snapshots.length, ...range };
  } finally {
    let broken = false;
    if (locked) {
      await client
        .query("SELECT pg_advisory_unlock(hashtext('revenueguard:ads'))")
        .catch(() => (broken = true));
    }
    client.release(broken);
  }
}
