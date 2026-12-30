# Correção no simulador

Dá baixa no pedido de um caso "pago sem baixa", somente no simulador, com aprovação registrada.

`POST /cases/:id/corrections`, cabeçalho `Idempotency-Key`, corpo JSON `{ "approvedBy": "nome" }`.
O nome é gravado como declarado; não há login.

## Estados de uma tentativa (`resolution_audit`)

| Estado            | Significado                                      | Final |
| ----------------- | ------------------------------------------------ | ----- |
| `pending`         | Chave reservada; a escrita pode ou não ter saído | não   |
| `uncertain`       | A escrita saiu e a baixa não foi confirmada      | não   |
| `applied`         | Baixa confirmada, pela resposta ou por releitura | sim   |
| `already_settled` | O pedido já tinha baixa, que não é da tentativa  | sim   |
| `refused`         | Recusada antes de escrever, com o motivo         | sim   |
| `failed`          | Fonte indisponível, ou releitura sem a baixa     | sim   |

Uma chave faz **no máximo uma escrita**. Repetir a chave devolve o registro; se ele não for final,
apenas relê o pedido: conclui como `applied` se houver baixa, ou como `failed` se não houver e o
prazo do envio tiver passado. Nova escrita exige chave nova.

## Garantias no banco

- Chave única. Duas recusas são registradas sem consumir a chave: chave usada em outro caso e
  pedido ocupado (repetir a mesma chave depois obtém o resultado).
- No máximo uma tentativa `pending`, `uncertain` ou `applied` por caso.
- No máximo uma tentativa `pending` ou `uncertain` por pedido, mesmo com mais de um caso nele.
- Trava consultiva de sessão por pedido durante a tentativa. Se o processo cair, a conexão fecha e a
  trava é liberada; um `pending` encontrado com a trava em mãos está órfão. A trava não expira.
- Antes do envio, grava-se `settle_after`: identificação do simulador (5 s), timeout de escrita
  (10 s) e margem (60 s). Antes disso, a tentativa sem baixa fica em aberto e o pedido não aceita
  outra escrita.
- Pedido cancelado que já registra uma transação não é reativado: `cancelled_after_settlement` se
  for a deste pagamento (a baixa já aconteceu), `cancelled_with_transaction` se for outra.
- Na releitura, um pedido cancelado depois do envio com a transação deste pagamento também conta
  como baixa confirmada.
- Uma baixa só é da tentativa se o `transaction_id` do pedido for o pagamento dela. Senão, ela
  termina `already_settled` com o motivo `settled_by_other_transaction`.

## Passos

Cada passo é uma transação própria na conexão que segura a trava. Nenhuma transação fica aberta
durante chamadas HTTP.

1. Chave já registrada e final: devolve o registro.
2. Trava do pedido. Ocupada: recusa `correction_in_progress`.
3. Trava do alvo (abaixo). Falhou: recusa sem escrever.
4. Conclui tentativas órfãs ou incertas do pedido, só por leitura. Sem `before`, nada foi escrito.
   Se alguma continuar em aberto, recusa `previous_outcome_unknown`.
5. Reserva a chave (`pending`).
6. Exige caso aberto ou em investigação da regra `paid_without_settlement` (senão,
   `rule_without_correction`); lê pagamento e pedido atuais; aplica a regra pura.
7. Grava `before` e `settle_after` (antes de escrever).
8. Identifica o simulador de novo. Falhou: `refused` (`target_not_simulator`), nada é escrito.
   Passou: uma única escrita, sem nova tentativa e sem seguir redirecionamento.
9. Sucesso com a transação deste pagamento: `applied` com `after`. Recusa explícita (4xx, ou
   resposta com o pedido ainda cancelado): relê só para registrar e termina `write_rejected`, como
   `already_settled` se a loja deu baixa por conta própria e `failed` nos demais casos. Nunca
   `applied`. Sem resposta confiável: `uncertain`, relê o pedido e, se houver baixa, `applied`; senão
   continua `uncertain`.

O caso não muda aqui. Quem o resolve é o ciclo seguinte, ao coletar o pedido com baixa.

## Trava do alvo

Todas precisam passar; o padrão é recusar. A última é repetida logo antes da escrita.

1. `CORRECTIONS_TARGET=simulator`.
2. `WOOCOMMERCE_URL` aponta para a própria máquina.
3. A própria loja responde em `/__simulator` que é o simulador.

## Falhas

| Falha                                 | Resultado                                             |
| ------------------------------------- | ----------------------------------------------------- |
| Loja ou PSP fora antes de escrever    | `failed`, nada escrito                                |
| Alvo deixa de ser o simulador         | `refused`, nada escrito; outra chave pode tentar      |
| Timeout ou resposta perdida           | `uncertain`; releitura antes de qualquer nova escrita |
| Banco sem resposta                    | Erro 500 e conexão fechada; a mesma chave reconcilia  |
| Queda antes de `before`               | `pending` órfão, concluído como `failed`              |
| Queda depois da escrita               | `pending` órfão, concluído pela releitura             |
| Escrita que chega depois da releitura | Em aberto até `settle_after`; depois vira `applied`   |

O tempo de banco de uma requisição soma no máximo 4 s (as chamadas à loja e ao PSP têm limites
próprios). No estouro a conexão é fechada: antes da escrita, nada é escrito; depois, o que o banco
recebeu ainda pode ser gravado, e repetir a chave só lê.

## Limites conhecidos

- Se a rede até o banco sumir sem fechar a conexão, o servidor pode manter a trava do pedido até
  perceber a queda, e novas solicitações respondem `correction_in_progress`.

- Uma escrita que chegue depois de `settle_after`, já dada como `not_applied`, não é registrada. Uma
  nova escrita não repete o efeito, porque `set_paid` não age em pedido já baixado.
- Caso com reembolso parcial não pode ser corrigido (`payment_refunded`).
- Caso de `refund_not_reflected` não tem correção: nada escreve reembolsos na loja.
- A escrita não é condicional ao estado lido. Se a loja der baixa e cancelar entre a leitura e a
  escrita, quem impede a reativação é o simulador, que ignora `set_paid` em pedido cancelado com
  transação.
- Se a loja der baixa sozinha com a mesma transação e a resposta do PUT se perder, a releitura não
  distingue essa baixa da desta escrita: a tentativa termina `applied` e o valor conta como
  reconciliado pela correção. Se a loja também cancelar o pedido (a corrida acima), ele ainda é lido
  como `applied`, mas não conta como reconciliado.
- Uma tentativa `uncertain` só é concluída quando alguém repete a solicitação; o worker não a revisa.
- O simulador guarda os pedidos em memória. Se for reiniciado depois de uma correção e antes da
  coleta, o caso segue aberto e uma nova correção é recusada como `already_corrected`.

### Num WooCommerce real

Leitura do código do `trunk` do WooCommerce (controlador REST de pedidos), sem teste em loja:

- `set_paid` só age se `needs_payment()`, que por padrão vale para `pending` e `failed` e pode ser
  alterado por plugin. Pedido cancelado ou em espera não mudaria de status, ao contrário do
  simulador, e a correção dele não funcionaria.
- `transaction_id` é gravado mesmo quando `set_paid` não age. Um pedido nunca pago, já cancelado ou
  em espera e cancelado depois, passaria a registrar a transação, e a regra o trataria como
  cancelado depois da baixa.
- Não há escrita condicional ao estado lido.

Ligar a correção a uma loja real exige resolver esses três pontos antes.

## Aprovação pelo painel

O painel é o único cliente novo da API: o navegador fala com o painel, e o servidor do painel fala
com a API. A escrita continua sendo a de `POST /cases/:id/corrections`, sem mudança.

### Quem pode acionar

- O painel escuta só em 127.0.0.1 e recusa qualquer pedido cujo `Host` não seja local, o que barra
  um domínio apontado para a própria máquina (para ele, `Origin` e `Host` coincidiriam).
- A ação exige `Origin` igual ao `Host` local e, se vier, `Sec-Fetch-Site: same-origin`.
- Nenhuma página pode emoldurar o painel (`frame-ancestors 'none'`), para não induzir o clique.

### Chave de idempotência

A chave vem do estado gravado, não do navegador, e vai no formulário desenhado junto com o caso:

- há tentativa em aberto (`pending` ou `uncertain`): a chave dela;
- senão: `painel-<caso>-<id da última tentativa encerrada que consumiu chave, ou 0>`.

Assim, clique duplo, recarga, voltar, outra aba e nova tentativa após resposta perdida enviam a
mesma chave. Depois de recusa ou falha, a tela redesenhada traz outra. Uma tela antiga reenvia a
chave antiga e só recebe o resultado já registrado.

### Estados na tela

| Situação                                    | Tela                                   | Ação oferecida      |
| ------------------------------------------- | -------------------------------------- | ------------------- |
| Envio em curso, ou `correction_in_progress` | em andamento                           | consultar de novo   |
| Histórico com `correction_in_progress`      | recusada, com o motivo                 | nova tentativa      |
| Tentativa `pending`                         | em andamento                           | consultar de novo   |
| `applied`, caso aberto                      | aplicada, aguardando a coleta          | nenhuma             |
| `applied`, caso resolvido e reconciliado    | confirmada pela coleta                 | nenhuma             |
| `applied`, caso resolvido sem reconciliar   | aplicada, sem confirmação da coleta    | nenhuma             |
| `already_settled`                           | pedido já tinha baixa, que não é desta | só após nova coleta |
| `refused`                                   | recusada, com o motivo                 | nova tentativa      |
| `failed`                                    | falhou, com o motivo                   | nova tentativa      |
| `uncertain`, ou o painel ficou sem resposta | resultado incerto                      | consultar de novo   |

"Consultar de novo" reenvia a mesma chave, que faz no máximo uma escrita. Se a API recusa a
solicitação antes de registrar (HTTP 4xx sem tentativa), nada foi escrito e a tela mostra falha.

Não há ação quando a última verificação não reavaliou o caso, quando há reembolso parcial, quando o
pedido cancelado registra a transação de outra cobrança, quando a correção já foi aplicada ou quando
outro caso visível do mesmo pedido tem tentativa em aberto. O caso de `refund_not_reflected` nunca
tem ação: a tela pede o registro do reembolso na loja, só enquanto a evidência vale.

### Reconciliado

Só conta o caso `resolved` por `order_settled` com uma tentativa `applied` quando, na última coleta:

- o pedido tem baixa e a transação dele é o pagamento do caso;
- o pagamento segue aprovado, e o valor contado não passa do líquido de reembolso;
- a cobrança não tem caso aberto ou em investigação.

Faltando qualquer condição, inclusive a transação do pedido ainda não coletada, a tentativa aparece
como aplicada, sem confirmação da coleta.

Soma por moeda, contando cada cobrança uma vez. A migração 005 guarda a transação do pedido e recua
o cursor da coleta de pedidos em 30 dias, ou até a correção aplicada mais antiga, sem nunca
avançá-lo. Até a coleta seguinte, nada dos casos antigos conta.

### Leitura

`GET /cases` passa a trazer, por caso, o valor reembolsado do pagamento e o histórico das
tentativas (quem, quando, resultado, status antes e depois), e o total reconciliado. Só leitura, sem
dados de compradores. No caso de reembolso, a evidência traz também o valor devolvido que a regra
usou e o que o pedido registra.
