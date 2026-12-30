import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

// Relativo a esta pasta: o Next pode ser iniciado de qualquer diretório.
const rootEnv = join(__dirname, '../../.env');

// A API lê o .env da raiz. O painel pega de lá só a API_PORT, sem levar os segredos para o
// próprio processo; o ambiente já definido prevalece.
if (!process.env.API_PORT && existsSync(rootEnv)) {
  const { API_PORT } = parseEnv(readFileSync(rootEnv, 'utf8'));
  if (API_PORT) process.env.API_PORT = API_PORT;
}

const nextConfig: NextConfig = {
  // O `next dev` registraria os argumentos da ação, que levam o nome de quem aprova.
  logging: { serverFunctions: false },
  // Nenhuma página pode emoldurar o painel e induzir o clique que aprova uma correção.
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    },
  ],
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
