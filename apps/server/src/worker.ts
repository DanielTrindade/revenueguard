import { setTimeout as sleep } from 'node:timers/promises';
import { type AdsSource, googleSource, metaSource, runAdsCycle } from './ads.ts';
import { cycleConfig, googleAdsConfig, metaConfig, positive, required } from './config.ts';
import { runCycle, SourceError } from './cycle.ts';
import { createPool, errorCode } from './db/pool.ts';

const pool = createPool(required('DATABASE_URL'));
const config = cycleConfig();
const intervalMs = positive('SYNC_INTERVAL_MINUTES', 3) * 60_000;
const once = process.argv.includes('--once');
/** Anúncios são opcionais: configuração incompleta não impede a conciliação. */
function adsSource<T>(config: () => T | null, source: (value: T) => AdsSource): AdsSource[] {
  try {
    const value = config();
    return value ? [source(value)] : [];
  } catch (error) {
    // A mensagem vem de `config.ts`: cita a variável, nunca o valor.
    console.error(JSON.stringify({ at: new Date(), error: String(error), ads: 'disabled' }));
    if (once) process.exitCode = 1;
    return [];
  }
}
const ads = [...adsSource(metaConfig, metaSource), ...adsSource(googleAdsConfig, googleSource)].map(
  (source) => ({ source, retryAt: 0 }),
);
/** Depois de uma falha em anúncios, não insiste a cada ciclo: gastaria o limite da API. */
const ADS_RETRY_MS = 60 * 60_000;

const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

/** O próximo ciclo recomeça do último cursor gravado. */
function report(error: unknown) {
  // Fora da coleta, o erro é do banco: só o código.
  const reason = error instanceof SourceError ? String(error) : errorCode(error as Error);
  console.error(JSON.stringify({ at: new Date(), error: reason }));
  if (once) process.exitCode = 1;
}

do {
  try {
    const summary = await runCycle(pool, config);
    console.log(JSON.stringify({ at: new Date(), ...(summary ?? { skipped: true }) }));
  } catch (error) {
    report(error);
  }
  // Separado: uma falha nos anúncios não interrompe a conciliação nem a outra plataforma.
  for (const entry of ads) {
    if (Date.now() < entry.retryAt) continue;
    try {
      const summary = await runAdsCycle(pool, entry.source);
      if (summary) console.log(JSON.stringify({ at: new Date(), ...summary }));
    } catch (error) {
      entry.retryAt = Date.now() + ADS_RETRY_MS;
      report(error);
    }
  }
  if (once) break;
  await sleep(intervalMs, undefined, { signal: stop.signal }).catch(() => {});
} while (!stop.signal.aborted);

await pool.end();
