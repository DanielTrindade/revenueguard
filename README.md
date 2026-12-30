# RevenueGuard

Conciliação de receita para pequenos e-commerces. Compara pedidos, pagamentos do PSP e mídia paga (Meta e Google), prioriza as divergências pelo valor envolvido e comprova quando foram corrigidas.

> **Status:** a primeira regra, "pago sem baixa", funciona de ponta a ponta com dados fictícios. Pelo painel, dá para aprovar a correção de um caso, acompanhar o resultado e ver os casos resolvidos. A correção só existe contra o simulador; não há login, e o nome de quem aprova é declarado.

O escopo, a arquitetura e as métricas estão no [brief do projeto](docs/revenueguard.md).

## Stack

TypeScript, Next.js com shadcn/ui, Fastify e PostgreSQL, em um monólito modular com um worker.

| Pasta            | Conteúdo                          |
| ---------------- | --------------------------------- |
| `apps/server`    | Coleta, regras, worker e API      |
| `apps/simulator` | Loja, PSP e anúncios fictícios    |
| `apps/web`       | Painel em Next.js e design system |
| `docs`           | Brief, correção e cenários        |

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

O painel mostra o valor sob investigação, os casos na ordem em que devem ser tratados, as evidências de cada um e a última verificação, com os pagamentos inconclusivos. Ele lê `GET /cases` a cada acesso, na porta `API_PORT` (4000), e não se atualiza sozinho: recarregue a página. As datas aparecem no fuso `America/Sao_Paulo`. A resposta bruta está em `curl http://127.0.0.1:4000/cases`.

O simulador cria 100 pedidos fictícios, com 3 pagos sem baixa que somam R$ 1.200,00, um deles já cancelado. Sem `--once`, o worker repete a cada 3 minutos.

### Reembolso não refletido na loja

A segunda regra (`refund_not_reflected`) abre um caso quando o Mercado Pago devolveu dinheiro e a loja ainda conta a venda como paga: pedido `processing` ou `completed`, sem o reembolso no status nem na lista de reembolsos. O valor exposto é o devolvido menos o que o pedido já registra e menos o saldo pago em outras cobranças do pedido. A regra só lê; o registro é feito pelo lojista, e a coleta seguinte encerra o caso. O simulador não traz um caso desses no conjunto de demonstração: os cenários estão nos testes (`refund-not-reflected.test.ts` e `refund.integration.test.ts`).

Escolhas conservadoras, ainda por confirmar:

- Pedido cancelado, pendente, em espera ou com falha não conta como venda paga: não há caso.
- Só a cobrança que deu a baixa, com valor igual ao total do pedido, abre caso. Para as demais, como uma duplicada, a regra devolve `inconclusive` (`refund_other_charge`); pedido dividido em cobranças ou moeda diferente, `amount_mismatch`.
- O pedido soma os reembolsos sem dizer de qual cobrança é cada um, e o registrado é descontado por inteiro da cobrança da baixa. Se o saldo de outra cobrança aprovada cobre o que falta, não há o que apontar, e um caso aberto se encerra (`other_charge_paid`).
- Contestação e mediação não são tratadas como reembolso.
- A loja tem a mesma tolerância da baixa (`SETTLEMENT_TOLERANCE_MINUTES`), contada da atualização mais recente entre as cobranças com reembolso, porque a data do reembolso não é coletada.
- A leitura da lista `refunds` do pedido foi testada só no simulador, não em um WooCommerce real.

### Reconstruir o estado a partir do ledger

`source_events` guarda cada versão de pedido e pagamento que a coleta recebeu. `orders` e `payments` são só o estado atual, e podem ser refeitos a partir dele, sem consultar a loja nem o PSP:

```bash
pnpm db:rebuild
```

Para cada pedido e pagamento vale o evento com a data mais nova na origem; no empate, o que chegou por último. O comando informa quantas linhas inseriu ou corrigiu, e uma segunda execução informa zero.

- Só altera `orders` e `payments`. Não apaga linhas nem toca em casos, auditoria, execuções ou cursores, e não concilia: os casos são reavaliados no próximo `pnpm worker --once`.
- Roda em uma única transação, com a mesma trava da coleta: espera o ciclo em andamento, e um ciclo que comece nesse intervalo é pulado.
- Se houver pedido ou pagamento sem nenhum evento no ledger, falha sem alterar nada e informa os IDs.
- Recupera apenas o que passou pela coleta. Não substitui backup do banco.
- Não refaz `campaign_snapshots`: os anúncios vêm da recoleta diária.

Duas limitações vêm de a coleta só atualizar o estado quando recebe um evento novo:

- Se um pedido ou pagamento volta a um estado já registrado, com a mesma data de origem, o retorno é tratado como reentrega e ignorado.
- Uma linha de `orders` ou `payments` alterada por fora não se conserta com a coleta seguinte, se ela trouxer o mesmo evento. Só `pnpm db:rebuild` a restaura.

### Medir a regra

`pnpm test:integration scenarios` roda o ciclo completo sobre 30 cenários simulados e rotulados. Os números, com os denominadores e o que a regra deixa passar, estão em [`docs/cenarios.md`](docs/cenarios.md).

### Anúncios da Meta (simulados)

Com `META_API_URL`, `META_ACCESS_TOKEN` e `META_AD_ACCOUNT_ID` como no `.env.example`, o `pnpm worker` também coleta, uma vez por dia, gasto e compras atribuídas dos últimos 30 dias, por campanha e dia, em `campaign_snapshots`. Ainda não há regra nem tela que use esses dados.

```sql
SELECT campaign_name, currency, attribution_window, sum(spend_cents) AS gasto_centavos,
       sum(conversion_value_cents) AS valor_atribuido_centavos
FROM campaign_snapshots
GROUP BY campaign_name, currency, attribution_window;
```

"Valor atribuído" é o que a plataforma declara, não pagamento confirmado. A janela é `7d_click` e conta só a ação `offsite_conversion.fb_pixel_purchase`. A conexão com uma conta real está pendente: falta validar nela o envio do token no cabeçalho, esse `action_type` e o formato das respostas.

Pendência: campanhas arquivadas ou excluídas podem deixar de vir na resposta e sumir na recoleta, que substitui o período inteiro. O gasto e as conversões delas sairiam dos totais. Falta confirmar em conta real e, se for o caso, pedir esses estados na consulta. Configuração incompleta da Meta é registrada pelo worker, que segue só com pedidos e pagamentos.

### Anúncios do Google Ads (simulados)

Com `GOOGLE_ADS_API_URL` e as demais variáveis `GOOGLE_*` como no `.env.example`, o `pnpm worker` coleta também o Google Ads, com a mesma frequência e tabela da Meta (`platform = 'google'`), mas recoleta os últimos 97 dias, contando hoje (a Meta, 30): a conversão entra no dia do clique, a janela pode chegar a 90 dias, e a folga relê o dia depois de ela fechar, mesmo que algumas coletas falhem. A consulta é GAQL por `googleAds:search`, após trocar o refresh token por um token de acesso. Uma falha em uma plataforma não interrompe a outra.

- **Gasto:** a API informa `cost_micros` (milionésimos da moeda). Cada linha de campanha e dia é convertida para centavos com meio centavo arredondado para cima (`(micros + 5000) / 10000`, inteiro). A soma das linhas pode diferir do total da plataforma em até meio centavo por linha.
- **Compras:** só a categoria `PURCHASE` de `metrics.conversions`, em consulta separada da de gasto. Frações são guardadas com até 6 casas, e o valor atribuído é arredondado para centavos.
- **Janela:** `conversion_action`, isto é, a configurada em cada ação de conversão da conta. Não é comparável com a `7d_click` da Meta, e uma mudança na configuração não fica registrada.

Pendente de validação em conta de teste ou real: o formato das respostas, a separação entre gasto e categoria de conversão, a moeda do valor atribuído, a vinda de campanhas removidas e se mais de uma ação de compra principal conta a mesma venda duas vezes. Contas de teste não geram métricas.

### Aprovar uma correção pelo painel

Com o fluxo acima em execução:

1. Em um caso de **Pendentes**, clique em "Dar baixa no pedido", confira pedido e valor, informe seu nome e aprove. O caso passa a "Aplicada, aguardando a coleta".
2. Rode `pnpm worker --once` e recarregue a página.
3. O caso aparece em **Resolvidos**, com quem aprovou, quando, o resultado e o status do pedido antes e depois.

O navegador não chama a API: a chamada sai do servidor do painel. O painel só atende `Host` local, só aceita a ação vinda dele mesmo e não pode ser emoldurado por outra página.

A chave de idempotência vem do histórico gravado: clique duplo, recarga, voltar ou nova consulta após resposta perdida repetem a mesma, e só uma recusa ou falha leva a outra. Em "Resultado incerto", use "Consultar novamente". Caso com evidência desatualizada, reembolso parcial ou correção já aplicada mostra o motivo no lugar da ação.

O **valor reconciliado** soma, por moeda, só os casos em que a coleta confirmou a baixa de uma correção aplicada. Para contar, a transação do pedido coletado precisa ser o pagamento do caso e a cobrança não pode ter caso ativo; reembolso reduz o valor. Caso resolvido por outro caminho não entra, e o valor não é receita recuperada.

### Pedir uma correção pela API

Pegue o `id` de um caso em `GET /cases` e peça a baixa:

```bash
curl -X POST http://127.0.0.1:4000/cases/1/corrections \
  -H 'content-type: application/json' \
  -H 'idempotency-key: correcao-0001' \
  -d '{"approvedBy": "Seu Nome"}'
pnpm worker --once   # só a nova coleta resolve o caso
```

O nome é gravado como declarado, sem verificação. Repetir a chave devolve o resultado registrado, sem nova escrita. Se o resultado for `uncertain` ou `pending`, repita a mesma chave para o servidor reler o pedido. Sem baixa, a tentativa continua em aberto por 75 segundos (identificação do simulador, timeout de escrita e margem), porque a escrita ainda pode chegar; só depois vira `failed`, e antes disso o pedido não aceita outra escrita, nem por outro caso dele. Uma baixa cuja transação não é o pagamento do caso aparece como `already_settled` (`settled_by_other_transaction`), não como `applied`. Para tentar escrever de novo depois de `failed` ou `refused`, use outra chave. Cada solicitação bem formada com chave nova fica em `resolution_audit`, inclusive recusas e falhas; as malformadas são rejeitadas antes, sem registro.

A correção só roda com `CORRECTIONS_TARGET=simulator` no `.env` (já presente no `.env.example`), com `WOOCOMMERCE_URL` na própria máquina e com a loja se identificando como simulador. O desenho está em [`docs/correcao-no-simulador.md`](docs/correcao-no-simulador.md).

Três limites:

- Se o painel ficar sem resposta antes de a API registrar a tentativa, a tela recarregada volta a oferecer a baixa. A chave é a mesma, então continua havendo no máximo uma escrita.
- Caso com reembolso parcial não pode ser corrigido: a solicitação é recusada como `payment_refunded`.
- O simulador guarda os pedidos em memória. Se os dados forem recriados (ao reiniciá-lo) depois de uma correção e antes da coleta, o caso fica aberto e bloqueado como `already_corrected`.

| Comando                       | O que faz                            |
| ----------------------------- | ------------------------------------ |
| `pnpm dev`                    | App web em `http://127.0.0.1:3000`   |
| `pnpm build`                  | Build de produção                    |
| `pnpm check`                  | Lint, typecheck e testes, como no CI |
| `pnpm db:rebuild`             | Refaz o estado a partir do ledger    |
| `pnpm lint:fix`               | Corrige formatação e lint            |
| `pnpm test:integration`       | Ciclo completo contra o PostgreSQL   |
| `pnpm test:watch`             | Testes em modo contínuo              |
| `pnpm db:up` / `pnpm db:down` | Sobe ou derruba o PostgreSQL local   |

As convenções do projeto estão em [`AGENTS.md`](AGENTS.md).

## Licença

[MIT](LICENSE)
