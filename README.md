# RevenueGuard

Conciliação de receita para pequenos e-commerces. Compara pedidos, pagamentos do PSP e mídia paga (Meta e Google), prioriza as divergências pelo valor envolvido e comprova quando foram corrigidas.

> **Status:** fundação do repositório. Ainda não há funcionalidades implementadas. O MVP usará dados fictícios e simuladores.

O escopo, a arquitetura e as métricas estão no [brief do projeto](docs/revenueguard.md).

## Stack

TypeScript, Fastify, PostgreSQL e Next.js, em um monólito modular com um worker. Fastify e Next.js entram junto com o código de produto.

## Desenvolvimento

Requisitos: Node.js 24, Corepack e Docker com Compose.

```bash
corepack enable
pnpm install
cp .env.example .env
pnpm db:up
pnpm check
```

| Comando                       | O que faz                            |
| ----------------------------- | ------------------------------------ |
| `pnpm check`                  | Lint, typecheck e testes, como no CI |
| `pnpm lint:fix`               | Corrige formatação e lint            |
| `pnpm test:watch`             | Testes em modo contínuo              |
| `pnpm db:up` / `pnpm db:down` | Sobe ou derruba o PostgreSQL local   |

As convenções do projeto estão em [`AGENTS.md`](AGENTS.md).

## Licença

[MIT](LICENSE)
