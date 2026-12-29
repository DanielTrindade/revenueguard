# RevenueGuard

Conciliação de receita para pequenos e-commerces. Compara pedidos, pagamentos do PSP e mídia paga (Meta e Google), prioriza as divergências pelo valor envolvido e comprova quando foram corrigidas.

> **Status:** a primeira regra, "pago sem baixa", funciona de ponta a ponta com dados fictícios. O painel lista os casos abertos e em investigação, só para leitura. A correção aprovada existe só pela API e só contra o simulador; não há login.

O escopo, a arquitetura e as métricas estão no [brief do projeto](docs/revenueguard.md).

## Stack

TypeScript, Next.js com shadcn/ui, Fastify e PostgreSQL, em um monólito modular com um worker.

| Pasta            | Conteúdo                             |
| ---------------- | ------------------------------------ |
| `apps/server`    | Coleta, regras, worker e API         |
| `apps/simulator` | WooCommerce e Mercado Pago fictícios |
| `apps/web`       | Painel em Next.js e design system    |
| `docs`           | Brief e desenho da correção          |

## Desenvolvimento

Requisitos: Node.js 24, Corepack e Docker com Compose.

```bash
corepack enable
pnpm install
cp .env.example .env
pnpm db:up
pnpm check
```

### Ver a primeira regra no painel

```bash
pnpm db:migrate
pnpm simulator       # em outro terminal
pnpm worker --once   # coleta e concilia uma vez
pnpm api             # em outro terminal
pnpm dev             # em outro terminal; abra http://127.0.0.1:3000
```

O painel mostra o valor sob investigação, os casos na ordem em que devem ser tratados, as evidências de cada um e a última verificação, com os pagamentos inconclusivos. Ele lê `GET /cases` (abertos e em investigação) a cada acesso, na porta `API_PORT` (4000), e não se atualiza sozinho: recarregue a página. As datas aparecem no fuso `America/Sao_Paulo`. A resposta bruta está em `curl http://127.0.0.1:4000/cases`.

O simulador cria 100 pedidos fictícios, com 3 pagos sem baixa que somam R$ 1.200,00, um deles já cancelado. Sem `--once`, o worker repete a cada 3 minutos.

### Pedir uma correção

Com o fluxo acima em execução, pegue o `id` de um caso em `GET /cases` e peça a baixa:

```bash
curl -X POST http://127.0.0.1:4000/cases/1/corrections \
  -H 'content-type: application/json' \
  -H 'idempotency-key: correcao-0001' \
  -d '{"approvedBy": "Seu Nome"}'
pnpm worker --once   # só a nova coleta resolve o caso
```

O nome é gravado como declarado, sem verificação. Repetir a chave devolve o resultado registrado, sem nova escrita. Se o resultado for `uncertain` ou `pending`, repita a mesma chave para o servidor reler o pedido. Sem baixa, a tentativa continua em aberto por 70 segundos desde o envio (timeout de escrita mais margem), porque a escrita ainda pode chegar; só depois vira `failed`, e antes disso o pedido não aceita outra escrita, nem por outro caso dele. Uma baixa cuja transação não é o pagamento do caso aparece como `already_settled` (`settled_by_other_transaction`), não como `applied`. Para tentar escrever de novo depois de `failed` ou `refused`, use outra chave. Cada solicitação bem formada com chave nova fica em `resolution_audit`, inclusive recusas e falhas; as malformadas são rejeitadas antes, sem registro.

A correção só roda com `CORRECTIONS_TARGET=simulator` no `.env` (já presente no `.env.example`), com `WOOCOMMERCE_URL` na própria máquina e com a loja se identificando como simulador. O desenho está em [`docs/correcao-no-simulador.md`](docs/correcao-no-simulador.md).

Dois limites:

- Caso com reembolso parcial não pode ser corrigido: a solicitação é recusada como `payment_refunded`.
- O simulador guarda os pedidos em memória. Se os dados forem recriados (ao reiniciá-lo) depois de uma correção e antes da coleta, o caso fica aberto e bloqueado como `already_corrected`.

| Comando                       | O que faz                            |
| ----------------------------- | ------------------------------------ |
| `pnpm dev`                    | App web em `http://127.0.0.1:3000`   |
| `pnpm build`                  | Build de produção                    |
| `pnpm check`                  | Lint, typecheck e testes, como no CI |
| `pnpm lint:fix`               | Corrige formatação e lint            |
| `pnpm test:integration`       | Ciclo completo contra o PostgreSQL   |
| `pnpm test:watch`             | Testes em modo contínuo              |
| `pnpm db:up` / `pnpm db:down` | Sobe ou derruba o PostgreSQL local   |

As convenções do projeto estão em [`AGENTS.md`](AGENTS.md).

## Licença

[MIT](LICENSE)
