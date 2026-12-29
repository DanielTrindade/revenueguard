import { setTimeout as sleep } from 'node:timers/promises';
import { cycleConfig, positive, required } from './config.ts';
import { runCycle } from './cycle.ts';
import { createPool } from './db/pool.ts';

const pool = createPool(required('DATABASE_URL'));
const config = cycleConfig();
const intervalMs = positive('SYNC_INTERVAL_MINUTES', 3) * 60_000;
const once = process.argv.includes('--once');

const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

do {
  try {
    const summary = await runCycle(pool, config);
    console.log(JSON.stringify({ at: new Date(), ...(summary ?? { skipped: true }) }));
  } catch (error) {
    // O próximo ciclo recomeça do último cursor gravado.
    console.error(JSON.stringify({ at: new Date(), error: String(error) }));
    if (once) process.exitCode = 1;
  }
  if (once) break;
  await sleep(intervalMs, undefined, { signal: stop.signal }).catch(() => {});
} while (!stop.signal.aborted);

await pool.end();
