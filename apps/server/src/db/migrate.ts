import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { transaction } from './pool.ts';

const DIRECTORY = new URL('./migrations/', import.meta.url);

export async function migrate(pool: Pool): Promise<string[]> {
  const files = (await readdir(DIRECTORY)).filter((name) => name.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    return await transaction(client, async () => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('revenueguard:migrate'))");
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
      const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
      const done = new Set(rows.map((row) => row.name));
      const pending = files.filter((name) => !done.has(name));
      for (const name of pending) {
        await client.query(await readFile(new URL(name, DIRECTORY), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      }
      return pending;
    });
  } finally {
    client.release();
  }
}
