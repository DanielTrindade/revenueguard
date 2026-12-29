import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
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
