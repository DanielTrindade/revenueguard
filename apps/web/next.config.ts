import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

// A API lê o .env da raiz. O painel pega de lá só a API_PORT, sem levar os segredos para o
// próprio processo; o ambiente já definido prevalece.
if (!process.env.API_PORT && existsSync('../../.env')) {
  const { API_PORT } = parseEnv(readFileSync('../../.env', 'utf8'));
  if (API_PORT) process.env.API_PORT = API_PORT;
}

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
