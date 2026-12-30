import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        // O mesmo atalho do tsconfig do painel, para testar a ação e o proxy.
        resolve: { alias: { '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)) } },
        test: {
          name: 'unit',
          include: ['apps/{server,simulator,web}/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/*.integration.test.ts'],
        },
      },
      {
        // Precisa de um PostgreSQL em execução; veja DATABASE_URL no .env.example.
        test: { name: 'integration', include: ['apps/server/**/*.integration.test.ts'] },
      },
    ],
  },
});
