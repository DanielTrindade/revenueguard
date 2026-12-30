# Regras de dinheiro, status, fuso e janela de análise

Descreve o que o código faz hoje. O que falta decidir está em [Pendências](#pendências-de-produto). Termos do domínio em [Cliente fictício](cliente-ficticio.md#termos).

## Dinheiro

Fontes: [`money.ts`](../apps/server/src/domain/money.ts), [`types.ts`](../apps/server/src/domain/types.ts), [`app.ts`](../apps/server/src/app.ts), [`pool.ts`](../apps/server/src/db/pool.ts).

- Todo valor é um **inteiro em centavos** acompanhado da moeda. R$ 389,90 é `38990` + `BRL`.
- Valores de pedido, pagamento e gasto da Meta são convertidos dígito a dígito, sem conta com número quebrado. Valor negativo, com mais de duas casas significativas ou grande demais para um inteiro seguro interrompe a coleta.
- Estimativas de anúncio podem ter mais casas e são arredondadas com meio centavo para cima: o valor atribuído (Meta e Google) e o gasto do Google, informado em micros (milionésimos da moeda). Cobranças nunca são arredondadas.
- Moedas diferentes nunca são somadas: os totais saem por moeda, e a fila só compara valores dentro da mesma moeda. A regra exige que moeda e valor do pagamento sejam iguais aos do pedido.
- **Valor exposto** de um caso: valor pago menos o reembolsado.
- **Valor sob investigação:** soma dos casos `open` e `investigating`, por moeda, contando cada cobrança uma vez (o maior valor exposto entre os casos dela).
- **Valor reconciliado:** só casos encerrados porque a coleta viu a baixa de uma correção aplicada; o valor não passa do pago menos o reembolsado. Condições em [Reconciliado](correcao-no-simulador.md#reconciliado). Não é receita recuperada.

## Status

Fonte: [`paid-without-settlement.ts`](../apps/server/src/domain/paid-without-settlement.ts).

### Do pedido (WooCommerce)

| Status                           | Como a regra trata                       |
| -------------------------------- | ---------------------------------------- |
| `processing`, `completed`        | Com baixa.                               |
| `pending`, `on-hold`, `failed`   | Sem baixa.                               |
| `cancelled`                      | Ver abaixo.                              |
| qualquer outro (ex.: `refunded`) | `inconclusive` (`order_status_unknown`). |

Um pedido `cancelled` que guarda a transação (`transaction_id`) do próprio pagamento **já recebeu a baixa** e foi cancelado depois: não abre caso. Sem transação, ou com a de outra cobrança, é tratado como sem baixa, com prioridade crítica.

### Do pagamento (Mercado Pago)

Só `approved` com saldo (pago menos reembolsado) maior que zero conta como dinheiro confirmado. Qualquer outro status, ou reembolso total, significa que não há o que apontar e encerra o caso aberto da cobrança.

### Ordem das perguntas

Para cada pagamento, a primeira resposta que se aplica vale:

| #   | Pergunta                                       | Resultado                                             |
| --- | ---------------------------------------------- | ----------------------------------------------------- |
| 1   | Não está aprovado, ou não sobrou saldo?        | `ok` (`payment_not_effective`)                        |
| 2   | Não tem referência a um pedido?                | `inconclusive` (`no_order_reference`)                 |
| 3   | O pedido não foi coletado?                     | `inconclusive` (`order_not_found`)                    |
| 4   | O pedido tem baixa?                            | `ok` (`order_settled`), sem conferir o valor          |
| 5   | Foi cancelado depois da baixa deste pagamento? | `ok` (`cancelled_after_settlement`)                   |
| 6   | O status do pedido é desconhecido?             | `inconclusive` (`order_status_unknown`)               |
| 7   | Moeda ou valor total diferem do pagamento?     | `inconclusive` (`amount_mismatch`)                    |
| 8   | Foi aprovado há menos que a tolerância?        | `waiting` (aguardando)                                |
| 9   | Nenhuma das anteriores                         | **divergente**: `critical` se cancelado, senão `high` |

`inconclusive` quer dizer que falta evidência para afirmar; o motivo é gravado na execução e nenhum caso é aberto.

### Do caso

Fontes: [`reconcile.ts`](../apps/server/src/reconcile.ts), [`001_init.sql`](../apps/server/src/db/migrations/001_init.sql).

- O banco aceita `open`, `investigating`, `resolved` e `false_positive`. O código só grava `open` e `resolved`.
- Há no máximo um caso ativo por regra e cobrança. Enquanto a divergência continua, prioridade, valor e evidência são atualizados.
- Só um resultado `ok` encerra o caso. Se a nova avaliação der `inconclusive` ou `waiting`, ele permanece aberto com os dados anteriores.
- Uma cobrança marcada `false_positive` não é reaberta. Uma cobrança resolvida que volta a divergir abre um caso novo.

Estados de uma correção: [Correção no simulador](correcao-no-simulador.md#estados-de-uma-tentativa-resolution_audit).

## Fuso

Fontes: [`day.ts`](../apps/server/src/domain/day.ts), [`ads.ts`](../apps/server/src/ads.ts), [`woocommerce.ts`](../apps/server/src/adapters/woocommerce.ts), [`format.ts`](../apps/web/src/lib/format.ts).

- Instantes são guardados em **UTC** (o horário universal de referência). O WooCommerce envia `date_modified_gmt` sem fuso, e o coletor o lê como UTC. O Mercado Pago envia a data com o fuso.
- A regra compara instantes; não usa o dia do calendário.
- O painel mostra as datas em `America/Sao_Paulo`, fixo no código.
- Nos anúncios, o **dia** é o do fuso da própria conta de anúncios, lido da plataforma. Ele pode não coincidir com o dia da loja.

## Janela de análise

Fontes: [`cycle.ts`](../apps/server/src/cycle.ts), [`ads.ts`](../apps/server/src/ads.ts), [`worker.ts`](../apps/server/src/worker.ts), [`config.ts`](../apps/server/src/config.ts).

| O quê                            | Regra atual                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Frequência de pedidos/pagamentos | A cada 3 minutos (`SYNC_INTERVAL_MINUTES`), contados do fim do ciclo.                                                                                                    |
| Primeira coleta                  | Registros alterados nos últimos **30 dias**.                                                                                                                             |
| Coletas seguintes                | A partir do cursor menos **10 minutos**. O cursor é a data de alteração mais recente já recebida, um por fonte; sem registro novo, não anda.                             |
| Conciliação                      | Reavalia **todos** os pagamentos já coletados, sem limite de idade.                                                                                                      |
| Tolerância                       | **5 minutos** (`SETTLEMENT_TOLERANCE_MINUTES`) desde a aprovação (ou, sem essa data, a última alteração), para o webhook chegar. Ao completar o prazo, já é divergência. |
| Ordem de coleta                  | Pagamentos antes de pedidos. Se uma das fontes falhar, nada é gravado nem conciliado.                                                                                    |
| Painel                           | Avisa que está atrasado quando a última verificação tem mais de 15 minutos ([`cases.ts`](../apps/web/src/lib/cases.ts)).                                                 |
| Anúncios                         | Uma vez a cada 24 h desde a última coleta bem-sucedida. Meta: 30 dias; Google: 97 dias; ambos contando hoje. Após falha, nova tentativa em 1 h.                          |

O que cada fonte entrega e como falha está em [Contratos dos adaptadores](adaptadores.md).

## Pendências de produto

- **Dia do relatório:** o projeto define que o fuso da loja determina o dia do relatório, mas não há relatório diário nem configuração de fuso da loja.
- **Janela de 30 dias:** um pagamento sem alteração há mais de 30 dias na primeira coleta nunca é visto. Um pagamento cujo pedido não foi alterado no período fica `order_not_found`, pois a conciliação não busca o pedido pelo número. Falta decidir a janela e se ela é configurável.
- **Registro atrasado na fonte:** se uma alteração só aparecer na API com data anterior ao cursor menos 10 minutos, ela se perde.
- **Estados do caso:** `investigating`, `false_positive` e o responsável pelo caso, previstos no brief, não têm operação nem campo.
- **Pedido com baixa e valor diferente** do pago não é apontado.
- **Pedido `refunded` com pagamento aprovado** fica inconclusivo; a regra de reembolso não refletido não existe.
- **Pagamento em duas partes** não é detectado ([cenários](cenarios.md#o-que-a-regra-deixa-passar)).
- **Taxas e receita líquida:** o brief as cita; nenhuma taxa é coletada e a receita líquida não é calculada.
- **Tempo de detecção e de resolução:** as datas são guardadas, mas nenhuma métrica é calculada.
