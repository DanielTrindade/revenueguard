import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// A API lê o .env da raiz; o painel precisa da mesma API_PORT. O ambiente já definido prevalece.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');

const nextConfig: NextConfig = {
  // Impede o `next dev` de criar ou alterar arquivos de instruções no projeto.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: {
    rules: {
      '*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' },
    },
  },
};

export default nextConfig;
