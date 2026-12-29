import { buildApi } from './app.ts';
import { correctionConfig, positive, required } from './config.ts';
import { createPool } from './db/pool.ts';

const pool = createPool(required('DATABASE_URL'));
const app = buildApi(pool, { corrections: correctionConfig() });
app.addHook('onClose', () => pool.end());
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => app.close());

// Sem autenticação ainda: escuta só na própria máquina.
const port = positive('API_PORT', 4000);
await app.listen({ port, host: '127.0.0.1' });
console.log(`API em http://127.0.0.1:${port}`);
