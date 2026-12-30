# Cenários da regra "pago sem baixa"

**Todos os dados são simulados.** Nenhum pedido, pagamento ou valor é real, e os cenários foram escritos por quem conhece a regra. Os números abaixo dizem se ela se comporta como o esperado nas situações listadas. Não dizem com que frequência essas situações acontecem em uma loja nem quanto o produto acertaria em produção.

```bash
pnpm db:up
pnpm test:integration scenarios
```

Os dados estão em [`apps/server/test/scenarios.ts`](../apps/server/test/scenarios.ts) e o teste, em `scenarios.integration.test.ts`, na mesma pasta.

## Como é medido

O simulador serve todos os cenários juntos e o ciclo real (coleta, ledger, regra e banco) roda três vezes, nos minutos 0, 10 e 20, com tolerância de 5 minutos. Antes de cada rodada o cursor é apagado, então tudo é reentregue.

O meio de pagamento simulado é Pix, exceto em "boleto vencido" (boleto) e "cartão recusado" (cartão de crédito). A regra não usa o meio para decidir.

Cada **cobrança** (pagamento) recebe um rótulo sobre o que aconteceu no negócio, definido pelos fatos do cenário, e não pela resposta da regra. Como quem os escreveu conhecia a regra, não é uma avaliação independente:

- **divergência:** houve dinheiro confirmado sem baixa além da tolerância. Continua sendo divergência se a baixa ou o reembolso vierem depois.
- **sem problema:** não houve; um alerta seria falso.
- **ambíguo:** os dados coletados não permitem afirmar.

Um **alerta** é um caso aberto para a cobrança em qualquer momento, mesmo que depois encerrado.

## Resultado

São 30 cenários e 33 cobranças: 15 divergências, 12 sem problema e 6 ambíguas.

| Métrica   | Conta                                                       | Resultado    |
| --------- | ----------------------------------------------------------- | ------------ |
| Precisão  | alertas em divergências ÷ alertas em cobranças não ambíguas | 13/13 (100%) |
| Cobertura | divergências com alerta ÷ todas as divergências conhecidas  | 13/15 (87%)  |
| Ambíguos  | alertas em cobranças ambíguas, fora das duas contas acima   | 0/6          |

Repetir o ciclo sobre os mesmos dados não cria nem altera evento, pedido, pagamento ou caso. Só `reconciliation_runs`, o histórico de execuções, ganha uma linha.

## O que a regra deixa passar

**Pedido pago em duas partes** (as duas divergências sem alerta). Duas cobranças aprovadas, de R$ 120,00 e R$ 100,00, para um pedido pendente de R$ 220,00. A regra compara cada pagamento sozinho com o total e devolve `inconclusive` (`amount_mismatch`) para as duas. O dinheiro está confirmado e ninguém é alertado; o par aparece apenas entre os inconclusivos da última verificação. Que lojas deste perfil recebam um pedido em duas cobranças é hipótese a confirmar.

## Cancelamento depois da baixa

O pedido recebe a baixa (`processing`) e a loja o cancela depois, com o pagamento ainda aprovado. O pedido cancelado que guarda a transação do próprio pagamento já recebeu a baixa: a regra não abre caso, encerra o que estiver aberto (`cancelled_after_settlement`) e a correção recusa reativá-lo. Era o único alerta falso da medição anterior, que tinha precisão de 13/14 (93%).

Isso depende de a loja manter a transação ao cancelar, como o simulador faz. **Falta confirmar em uma loja WooCommerce real**, nos dois sentidos: se ela apaga a transação, o alerta falso volta; se o plugin de pagamento grava a transação antes da baixa, um pedido pago e cancelado sem baixa deixaria de ser apontado. Sem a transação, ou com a de outra cobrança, o caso continua crítico; com a de outra cobrança, a correção também recusa. Pode haver um reembolso pendente, mas isso é outro problema, que esta regra não nomeia.

100% de precisão vale só para os cenários desta lista.

## Observação sobre cobrança em duplicidade

Com duas cobranças do valor cheio e o pedido pendente, abrem-se dois casos, e as duas somam no valor sob investigação. Quando a loja dá baixa por uma delas, **os dois casos encerram** como `order_settled`, e a segunda cobrança deixa de aparecer. Para esta regra está correto, mas o cliente continua cobrado duas vezes: quem precisa apontar isso é a regra de duplicidade, ainda não implementada.

## Os cenários

| Rótulo       | Cenário                                                       | Termina como                        |
| ------------ | ------------------------------------------------------------- | ----------------------------------- |
| divergência  | pago e pedido pendente                                        | caso aberto, alta                   |
| divergência  | pago e pedido em espera                                       | caso aberto, alta                   |
| divergência  | pago e pedido já cancelado                                    | caso aberto, crítica                |
| divergência  | reembolso parcial de pedido sem baixa                         | caso aberto, só o saldo             |
| divergência  | loja cancela o pedido pago depois do alerta                   | mesmo caso, sobe para crítica       |
| divergência  | baixa chega depois do alerta                                  | resolvido (`order_settled`)         |
| divergência  | pagamento é devolvido depois do alerta                        | resolvido (`payment_not_effective`) |
| divergência  | aviso não chega e a tolerância vence                          | caso aberto                         |
| divergência  | pagamento coletado antes do pedido                            | caso aberto quando o pedido chega   |
| divergência  | pedido e pagamento entregues em duplicata                     | um caso só                          |
| divergência  | versão antiga (pendente) do pagamento chega depois            | caso continua aberto                |
| divergência  | duas cobranças do valor cheio e depois uma só baixa           | dois casos, ambos resolvidos        |
| divergência  | pedido pago em duas partes que somam o total                  | **sem alerta** (`amount_mismatch`)  |
| sem problema | loja cancela o pedido depois da baixa                         | sem caso                            |
| sem problema | baixa chega dentro da tolerância                              | sem caso                            |
| sem problema | Pix ainda não pago                                            | sem caso                            |
| sem problema | boleto vencido e pedido cancelado                             | sem caso                            |
| sem problema | cartão recusado                                               | sem caso                            |
| sem problema | pagamento e pedido reembolsados                               | sem caso                            |
| sem problema | estorno total com o pagamento ainda como aprovado             | sem caso                            |
| sem problema | cobrança contestada                                           | sem caso                            |
| sem problema | primeira tentativa recusada e segunda aprovada com baixa      | sem caso                            |
| sem problema | versão antiga (pendente) do pedido chega depois da baixa      | sem caso                            |
| sem problema | versão antiga (aprovada) do pagamento chega depois do estorno | sem caso                            |
| ambíguo      | pagamento avulso, sem referência a pedido                     | `no_order_reference`                |
| ambíguo      | referência com o prefixo de outra loja                        | `no_order_reference`                |
| ambíguo      | referência a um pedido que a loja não devolve                 | `order_not_found`                   |
| ambíguo      | valor pago diferente do total do pedido                       | `amount_mismatch`                   |
| ambíguo      | pedido em status que a regra não conhece                      | `order_status_unknown`              |
| ambíguo      | aprovado há pouco, ainda dentro da tolerância                 | aguardando                          |

## Fora daqui

- Tempo até detectar, tempo de resolução e comparação com a checagem manual, previstos no brief.
- Moeda diferente e a tolerância exatamente no limite: ficam nos testes unitários da regra.
- Falha de fonte e ciclos simultâneos: ficam em `cycle.integration.test.ts`.
- O gabarito de 100 pedidos do simulador continua à parte, sem mudança.
