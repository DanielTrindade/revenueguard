# RevenueGuard

Conciliação de receita para pequenos e-commerces. Compara pedidos, pagamentos do PSP e mídia paga (Meta e Google), prioriza as divergências pelo valor envolvido e comprova quando foram corrigidas.

> **Status:** a primeira regra, "pago sem baixa", funciona de ponta a ponta com dados fictícios. O painel ainda não mostra os casos.

O escopo, a arquitetura e as métricas estão no [brief do projeto](docs/revenueguard.md).

## Stack

TypeScript, Next.js com shadcn/ui, Fastify e PostgreSQL, em um monólito modular com um worker.

| Pasta            | Conteúdo                             |
| ---------------- | ------------------------------------ |
| `apps/server`    | Coleta, regras, worker e API         |
| `apps/simulator` | WooCommerce e Mercado Pago fictícios |
| `apps/web`       | Painel em Next.js e design system    |
| `docs`           | Brief do projeto                     |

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

### Ver a primeira regra funcionando

```bash
pnpm db:migrate
pnpm simulator       # em outro terminal
pnpm worker --once   # coleta e concilia uma vez
pnpm api             # em outro terminal
curl http://127.0.0.1:4000/cases
```

O simulador cria 100 pedidos fictícios, com 3 pagos sem baixa que somam R$ 1.200,00, um deles já cancelado. Sem `--once`, o worker repete a cada 3 minutos.

| Comando                       | O que faz                            |
| ----------------------------- | ------------------------------------ |
| `pnpm dev`                    | App web em `http://localhost:3000`   |
| `pnpm build`                  | Build de produção                    |
| `pnpm check`                  | Lint, typecheck e testes, como no CI |
| `pnpm lint:fix`               | Corrige formatação e lint            |
| `pnpm test:integration`       | Ciclo completo contra o PostgreSQL   |
| `pnpm test:watch`             | Testes em modo contínuo              |
| `pnpm db:up` / `pnpm db:down` | Sobe ou derruba o PostgreSQL local   |

As convenções do projeto estão em [`AGENTS.md`](AGENTS.md).

## Licença

[MIT](LICENSE)
