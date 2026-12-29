import { required } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool } from './db/pool.ts';

const pool = createPool(required('DATABASE_URL'));
try {
  const applied = await migrate(pool);
  console.log(applied.length ? `Migrações aplicadas: ${applied.join(', ')}` : 'Banco atualizado');
} finally {
  await pool.end();
}
