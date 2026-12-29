# RevenueGuard

Conciliação de receita para pequenos e-commerces. Compara pedidos, pagamentos do PSP e mídia paga (Meta e Google), prioriza as divergências pelo valor envolvido e comprova quando foram corrigidas.

> **Status:** fundação do repositório e do app web. Ainda não há funcionalidades implementadas. O MVP usará dados fictícios e simuladores.

O escopo, a arquitetura e as métricas estão no [brief do projeto](docs/revenueguard.md).

## Stack

TypeScript, Next.js com shadcn/ui, Fastify e PostgreSQL, em um monólito modular com um worker. O Fastify e o worker entram junto com o código de produto.

| Pasta      | Conteúdo                          |
| ---------- | --------------------------------- |
| `apps/web` | Painel em Next.js e design system |
| `docs`     | Brief do projeto                  |

## Desenvolvimento

Requisitos: Node.js 24, Corepack e Docker com Compose.

```bash
corepack enable
pnpm install
cp .env.example .env
pnpm db:up
pnpm check
pnpm dev
```

| Comando                       | O que faz                            |
| ----------------------------- | ------------------------------------ |
| `pnpm dev`                    | App web em `http://localhost:3000`   |
| `pnpm build`                  | Build de produção                    |
| `pnpm check`                  | Lint, typecheck e testes, como no CI |
| `pnpm lint:fix`               | Corrige formatação e lint            |
| `pnpm test:watch`             | Testes em modo contínuo              |
| `pnpm db:up` / `pnpm db:down` | Sobe ou derruba o PostgreSQL local   |

As convenções do projeto estão em [`AGENTS.md`](AGENTS.md).

## Licença

[MIT](LICENSE)
