import type { Pool } from 'pg';
import { fetchAdAccount, fetchCampaignSnapshots, type MetaConfig } from './adapters/meta.ts';
import { SourceError } from './cycle.ts';
import { transaction } from './db/pool.ts';
import { addDays, dayIn } from './domain/day.ts';
import { ingestSnapshot } from './ingest.ts';

export type AdsSummary = {
  platform: 'meta';
  snapshots: number;
  since: string;
  until: string;
};

const INTERVAL_MS = 24 * 60 * 60 * 1000;
/** A plataforma revisa números de dias passados (a Meta, por até 28). */
const DAYS = 30;

/**
 * Uma vez por dia, recoleta os últimos dias de anúncios e substitui o período inteiro, para que
 * uma linha que a plataforma deixou de informar não sobre. Devolve `null` se não estiver na hora
 * ou se outra coleta estiver em andamento.
 */
export async function runAdsCycle(
  pool: Pool,
  meta: MetaConfig,
  now: Date = new Date(),
): Promise<AdsSummary | null> {
  const source = `meta:${meta.accountId}`;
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
      const account = await fetchAdAccount(meta);
      const until = dayIn(account.timezone, now);
      const range = { since: addDays(until, 1 - DAYS), until };
      const snapshots = await fetchCampaignSnapshots(meta, account, range);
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
    return { platform: 'meta', snapshots: snapshots.length, ...range };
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
