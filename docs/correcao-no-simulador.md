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
| `already_settled` | O pedido já tinha baixa; nada foi escrito        | sim   |
| `refused`         | Recusada antes de escrever, com o motivo         | sim   |
| `failed`          | Fonte indisponível, ou releitura sem a baixa     | sim   |

Uma chave faz **no máximo uma escrita**. Repetir a chave devolve o registro; se ele não for final,
apenas relê o pedido e o conclui como `applied` ou `failed`. Nova escrita exige chave nova.

## Garantias no banco

- Chave única. Duas recusas são registradas sem consumir a chave: chave usada em outro caso e
  pedido ocupado (repetir a mesma chave depois obtém o resultado).
- No máximo uma tentativa `pending`, `uncertain` ou `applied` por caso.
- Trava consultiva de sessão por pedido durante a tentativa. Se o processo cair, a conexão fecha e a
  trava é liberada; um `pending` encontrado com a trava em mãos está órfão. Não há prazo de validade.

## Passos

Cada passo é uma transação própria na conexão que segura a trava. Nenhuma transação fica aberta
durante chamadas HTTP.

1. Chave já registrada e final: devolve o registro.
2. Trava do pedido. Ocupada: recusa `correction_in_progress`.
3. Trava do alvo (abaixo). Falhou: recusa sem escrever.
4. Conclui tentativas órfãs ou incertas do pedido, só por leitura. Sem `before`, nada foi escrito.
5. Reserva a chave (`pending`).
6. Exige caso aberto ou em investigação; lê pagamento e pedido atuais; aplica a regra pura.
7. Grava `before` (antes de escrever).
8. Uma única escrita, sem nova tentativa e sem seguir redirecionamento.
9. Sucesso: `applied` com `after`. Qualquer outra resposta: `uncertain`, relê o pedido e, se houver
   baixa, `applied`; se a loja rejeitou (4xx) e não há baixa, `failed`; senão continua `uncertain`.

O caso não muda aqui. Quem o resolve é o ciclo seguinte, ao coletar o pedido com baixa.

## Trava do alvo

Todas precisam passar; o padrão é recusar.

1. `CORRECTIONS_TARGET=simulator`.
2. `WOOCOMMERCE_URL` aponta para a própria máquina.
3. A própria loja responde em `/__simulator` que é o simulador.

## Falhas

| Falha                                 | Resultado                                             |
| ------------------------------------- | ----------------------------------------------------- |
| Loja ou PSP fora antes de escrever    | `failed`, nada escrito                                |
| Timeout ou resposta perdida           | `uncertain`; releitura antes de qualquer nova escrita |
| Queda antes de `before`               | `pending` órfão, concluído como `failed`              |
| Queda depois da escrita               | `pending` órfão, concluído pela releitura             |
| Escrita que chega depois da releitura | A operação `set_paid` não age em pedido já baixado    |

## Limites conhecidos

- Uma tentativa `uncertain` só é concluída quando alguém repete a solicitação; o worker não a revisa.
- O simulador guarda os pedidos em memória. Se for reiniciado depois de uma correção e antes da
  coleta, o caso segue aberto e uma nova correção é recusada como `already_corrected`.
