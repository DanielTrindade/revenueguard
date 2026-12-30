# Cliente fictício e conciliação manual de referência

**Tudo aqui é inventado.** A loja, as pessoas, os pedidos e os valores não existem. O perfil segue a hipótese de primeiro cliente do [brief](revenueguard.md), que ainda precisa ser validada com lojistas reais.

## Termos

| Termo       | Significado                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| Pedido      | A compra registrada na loja (WooCommerce, a plataforma que roda a loja virtual).                           |
| PSP         | Intermediador de pagamento, aqui o Mercado Pago: é quem recebe o dinheiro do comprador.                    |
| Cobrança    | Um pagamento no PSP. Um pedido pode ter mais de uma.                                                       |
| Baixa       | A loja marcar o pedido como pago (status `processing` ou `completed`).                                     |
| Webhook     | Aviso automático que o PSP envia à loja quando o pagamento muda. Se ele falha, o pedido fica sem baixa.    |
| Conciliação | Comparar o que a loja diz com o que o PSP diz, item a item, e explicar cada diferença.                     |
| Pix, boleto | Meios de pagamento brasileiros. O Pix confirma em instantes; o boleto pode ser pago dias depois ou nunca.  |
| Conversão   | Venda que uma plataforma de anúncios (Meta, Google) atribui a uma campanha. Não prova que houve pagamento. |

## A loja

**Casa Jatobá** (nome inventado), loja virtual de itens para casa.

- Loja em WooCommerce, recebimento por Mercado Pago, com Pix e boleto.
- Anúncios na Meta e no Google Ads.
- Cerca de 100 pedidos por dia, tíquete médio de R$ 272,61 (o do conjunto simulado).
- Fuso `America/Sao_Paulo`, moeda BRL.
- Duas funções envolvidas: a responsável pelo financeiro e a responsável pelo tráfego pago.

## Três problemas prioritários

A ordem é a de implementação das regras no [brief](revenueguard.md). Que esses problemas ocorram com frequência relevante é hipótese.

| #   | Problema                                                                 | Decisão ou perda que muda                                                                       | Situação no produto                                                                                  |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | **Pago sem baixa:** o Mercado Pago aprovou e o pedido segue sem baixa.   | Entregar o pedido pago antes que ele seja cancelado; se já foi cancelado, reativar ou devolver. | Implementado ([`paid-without-settlement.ts`](../apps/server/src/domain/paid-without-settlement.ts)). |
| 2   | **Conversão sem pagamento:** o anúncio conta uma venda que não foi paga. | Quanto investir em cada campanha.                                                               | Só a coleta dos números das plataformas. Não há regra.                                               |
| 3   | **Reembolso não refletido:** o dinheiro voltou e a loja não mostra.      | Não despachar o que foi devolvido e não contar como receita.                                    | Não há regra.                                                                                        |

## Conciliação manual de referência

É o processo que a Casa Jatobá faria sem o produto, e o gabarito para conferir o resultado dele. Os dados são os do simulador ([`dataset.ts`](../apps/simulator/src/dataset.ts)): 100 pedidos criados ao longo das 24 horas anteriores à partida do simulador, um a cada 14 minutos. O período atravessa dois dias do calendário, então a conferência abaixo cobre o conjunto inteiro, e não um dia. Os valores são sempre os mesmos; as datas mudam a cada partida.

O tempo gasto nesse processo não foi medido.

### Passos

1. Exportar do Mercado Pago os pagamentos do período: identificador, status, valor, valor reembolsado e referência externa.
2. Só depois, exportar da loja os pedidos: número, status, total e identificador da transação. Nessa ordem, um pedido baixado entre as duas exportações não parece divergente.
3. Separar os pagamentos aprovados.
4. Ligar cada um ao pedido pela referência externa: `WC-1018` é o pedido 1018. Sem referência, anotar como pendente de explicação, sem adivinhar o pedido.
5. Conferir se o pedido tem baixa. Se não tem, conferir se o valor e a moeda batem. Um pedido cancelado que guarda a transação deste mesmo pagamento já teve a baixa e não é listado ([`cancelled_after_settlement`](../apps/server/src/domain/paid-without-settlement.ts)).
6. Listar os pagos sem baixa, com os cancelados primeiro e depois do maior para o menor valor.
7. Conferir que os totais fecham.

### Pedidos na loja

| Status       | Leitura                             | Pedidos |            Valor |
| ------------ | ----------------------------------- | ------: | ---------------: |
| `completed`  | Com baixa                           |      29 |      R$ 7.450,52 |
| `processing` | Com baixa                           |      53 |     R$ 14.779,74 |
| `pending`    | 6 não pagos e **2 pagos sem baixa** |       8 |      R$ 2.475,15 |
| `cancelled`  | 5 não pagos e **1 pago sem baixa**  |       6 |      R$ 1.621,85 |
| `failed`     | Pagamento recusado                  |       3 |        R$ 693,99 |
| `refunded`   | Reembolsado                         |       1 |        R$ 239,71 |
| **Total**    |                                     | **100** | **R$ 27.260,96** |

### Pagamentos no Mercado Pago

| Status e referência      | Pagamentos |            Valor |
| ------------------------ | ---------: | ---------------: |
| Aprovado, com referência |         85 |     R$ 23.430,26 |
| Aprovado, sem referência |          1 |        R$ 150,00 |
| Pendente                 |          6 |      R$ 1.824,15 |
| Cancelado (vencido)      |          5 |      R$ 1.072,85 |
| Recusado                 |          3 |        R$ 693,99 |
| Reembolsado              |          1 |        R$ 239,71 |
| **Total**                |    **101** | **R$ 27.410,96** |

O total do PSP supera o da loja em R$ 150,00: é o pagamento sem referência.

### Fechamento

| Conta                       | Cobranças |           Valor |
| --------------------------- | --------: | --------------: |
| Pagamentos aprovados        |        86 |    R$ 23.580,26 |
| (−) sem referência a pedido |         1 |       R$ 150,00 |
| (−) com baixa na loja       |        82 |    R$ 22.230,26 |
| **(=) pagos sem baixa**     |     **3** | **R$ 1.200,00** |

### Os três casos

| Ordem | Pedido | Pagamento |     Valor | Status do pedido | Prioridade |
| ----: | -----: | --------: | --------: | ---------------- | ---------- |
|     1 |   1047 |    900047 | R$ 549,00 | `cancelled`      | crítica    |
|     2 |   1018 |    900018 | R$ 389,90 | `pending`        | alta       |
|     3 |   1074 |    900074 | R$ 261,10 | `pending`        | alta       |

### O que fica de fora

- **Pagamento 900500, R$ 150,00:** aprovado, sem referência a pedido. Não dá para afirmar que há divergência; o sistema o registra como inconclusivo (`no_order_reference`).
- **Pedido 1100, R$ 239,71:** reembolsado nos dois lados, sem diferença.

R$ 1.200,00 é o **valor sob investigação**: dinheiro confirmado cuja baixa falta. Não é valor reconciliado nem receita recuperada ([definições](revenueguard.md#métricas-de-valor)).

## Como conferir no sistema

Siga [Ver a primeira regra no painel](../README.md#ver-a-primeira-regra-no-painel). O painel deve mostrar os três casos acima, R$ 1.200,00 sob investigação e um pagamento inconclusivo. O teste [`dataset.test.ts`](../apps/simulator/src/dataset.test.ts) garante 100 pedidos, 85 aprovados com referência, 82 com baixa e R$ 1.200,00 divergentes. Casos de borda (duplicata, fora de ordem, pagamento em duas partes) estão em [`cenarios.md`](cenarios.md).

Os anúncios simulados **não têm relação com esses pedidos**. Por isso o problema 2 não tem conciliação de referência.

## Pendências de produto

- Confirmar com lojistas os três problemas e a ordem entre eles.
- Cobrança em duplicidade ficou fora dos três. O brief cita "cobranças duplicadas" entre os problemas e "evento duplicado" entre as regras a implementar; falta decidir se são a mesma coisa. Evento repetido já é descartado na ingestão; cliente cobrado duas vezes não é apontado ([exemplo](cenarios.md#observação-sobre-cobrança-em-duplicidade)).
- Definir os dados simulados e o processo manual de referência para conversão sem pagamento e reembolso não refletido.
