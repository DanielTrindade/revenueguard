import { buildSimulator } from './app.ts';
import { createDataset } from './dataset.ts';

const port = Number(process.env.SIMULATOR_PORT ?? 4010);
const app = buildSimulator({
  dataset: createDataset(),
  consumerKey: 'ck_simulado',
  consumerSecret: 'cs_simulado',
  accessToken: 'TEST-simulado',
  metaAccessToken: 'SIMULADO-meta',
});
await app.listen({ port, host: '127.0.0.1' });
console.log(`Simulador (dados fictícios) em http://127.0.0.1:${port}`);
