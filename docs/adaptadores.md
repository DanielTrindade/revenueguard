# Contratos dos adaptadores

Um **adaptador** é o código que conversa com um sistema externo e traduz a resposta para o formato interno. Este documento descreve o que cada um faz hoje.

**Os quatro só foram exercitados contra o simulador e testes locais.** Nenhum foi validado em loja ou conta real.

## Comum a todos

Fontes: [`http.ts`](../apps/server/src/adapters/http.ts), [`config.ts`](../apps/server/src/config.ts).

| Item           | Comportamento das leituras                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Tempo limite   | 15 s por chamada.                                                                                                                             |
| Tentativas     | Até 4, com esperas de 0,5 s, 1 s e 2 s. O cabeçalho `Retry-After` (quanto a fonte pede para esperar, em segundos) pode aumentá-las, até 30 s. |
| Repete         | Falha de rede, tempo esgotado, resposta que não é JSON, HTTP 429 (limite de chamadas) e 5xx (erro no servidor da fonte).                      |
| Não repete     | Outros 4xx (o pedido está errado ou sem permissão), redirecionamento e credencial com caractere inválido. Meta e Google têm regras próprias.  |
| Credenciais    | Vêm de variáveis de ambiente e vão no cabeçalho ou no corpo, nunca no endereço.                                                               |
| Dados pessoais | O restante da resposta, inclusive dados do comprador, é descartado.                                                                           |

Termos: **paginação** é ler um resultado grande em partes; **janela de releitura** é o período lido de novo a cada coleta, para pegar alterações; **idempotência** é repetir uma operação sem repetir o efeito.

## WooCommerce (loja)

Fontes: [`woocommerce.ts`](../apps/server/src/adapters/woocommerce.ts), [`cycle.ts`](../apps/server/src/cycle.ts), [`corrections.ts`](../apps/server/src/corrections.ts).

**Autenticação:** HTTP Basic com `WOOCOMMERCE_CONSUMER_KEY` e `WOOCOMMERCE_CONSUMER_SECRET`, em `WOOCOMMERCE_URL`.

### Leitura

| Chamada                          | Uso                                                           |
| -------------------------------- | ------------------------------------------------------------- |
| `GET /wp-json/wc/v3/orders`      | Coleta.                                                       |
| `GET /wp-json/wc/v3/orders/{id}` | Antes de uma correção e para conferir o resultado dela.       |
| `GET /__simulator`               | Confirma que o alvo é o simulador. Não existe no WooCommerce. |

Numa correção, o pedido só é relido depois da escrita se ela for recusada ou ficar incerta. Quando o `PUT` confirma a baixa, vale a própria resposta ([`corrections.ts`](../apps/server/src/corrections.ts)).

`GET /__simulator` é exceção ao [comportamento comum](#comum-a-todos): tempo limite de 5 s, uma única tentativa, sem autenticação, e qualquer falha significa que o alvo não é o simulador.

Campos guardados: `id`, `status`, `currency`, `total`, `date_modified_gmt` e `transaction_id`.

- **Paginação:** `per_page=100` e `page`, ordenado por ID (que não muda). Para quando vem uma página com menos de 100.
- **Releitura:** `modified_after` com `dates_are_gmt=true`: 30 dias na primeira coleta, depois o cursor menos 10 minutos.

### Escrita (somente simulador)

`PUT /wp-json/wc/v3/orders/{id}` com `{ "set_paid": true, "transaction_id": "<id do pagamento>" }`.

- Uma única chamada, sem nova tentativa e sem seguir redirecionamento; tempo limite de 10 s.
- 4xx: a loja rejeitou. 5xx, rede ou tempo esgotado: resultado incerto, e o pedido é relido antes de qualquer outra escrita.
- Travas, aprovação, chave de idempotência e auditoria: [Correção no simulador](correcao-no-simulador.md), que também lista [o que difere em um WooCommerce real](correcao-no-simulador.md#num-woocommerce-real).

## Mercado Pago (PSP)

Fontes: [`mercado-pago.ts`](../apps/server/src/adapters/mercado-pago.ts), [`cycle.ts`](../apps/server/src/cycle.ts).

**Autenticação:** `Authorization: Bearer` (token enviado no cabeçalho) com `MERCADO_PAGO_ACCESS_TOKEN`, em `MERCADO_PAGO_URL`.

**Escrita:** nenhuma.

| Chamada                   | Uso                    |
| ------------------------- | ---------------------- |
| `GET /v1/payments/search` | Coleta.                |
| `GET /v1/payments/{id}`   | Antes de uma correção. |

Campos guardados: `id`, `status`, `external_reference`, `currency_id`, `transaction_amount`, `transaction_amount_refunded` (ausente vale zero), `payment_method_id`, `date_approved` e `date_last_updated`.

- **Ligação com o pedido:** `external_reference` é o prefixo da loja seguido do número do pedido (`WC-1018`). O prefixo vem de `MERCADO_PAGO_REFERENCE_PREFIX` (padrão `WC-`). Fora desse formato, o pagamento fica sem pedido.
- **Paginação:** `limit=50` e `offset`, ordenado por `date_created` crescente, até alcançar `paging.total`. Resposta sem esses campos, ou página vazia antes do total, é erro.
- **Releitura:** `range=date_last_updated`, de `begin_date` até `NOW`: 30 dias na primeira coleta, depois o cursor menos 10 minutos.

Uma falha na loja ou no PSP, esgotadas as tentativas, descarta o ciclo inteiro; o seguinte recomeça do cursor anterior. Registro repetido não gera efeito: o ledger (histórico que só recebe inclusões) descarta o que já tem ([`ingest.ts`](../apps/server/src/ingest.ts)).

## Meta (anúncios)

Fontes: [`meta.ts`](../apps/server/src/adapters/meta.ts), [`ads.ts`](../apps/server/src/ads.ts).

API Marketing, versão `v27.0`. **Autenticação:** Bearer com `META_ACCESS_TOKEN`; a permissão necessária é `ads_read`. Conta em `META_AD_ACCOUNT_ID`. O código não renova o token. Sem `META_API_URL`, não há coleta.

**Escrita:** nenhuma.

| Chamada                                                | Uso                                             |
| ------------------------------------------------------ | ----------------------------------------------- |
| `GET /v27.0/act_{conta}?fields=currency,timezone_name` | Moeda e fuso da conta.                          |
| `GET /v27.0/act_{conta}/insights`                      | Gasto e compras atribuídas, por campanha e dia. |

- **O que conta como compra:** só a ação `offsite_conversion.fb_pixel_purchase` (compra medida pelo pixel, o código de medição no site), na janela de atribuição `7d_click` (compra até 7 dias após o clique). Sem a ação, vale zero.
- **Paginação:** `limit=100` e o cursor `after`, enquanto houver `paging.next`. O endereço de `next` não é usado. Cursor repetido ou ausente é erro.
- **Releitura:** 30 dias, contando hoje.
- **Erros:** códigos 102 e 190 (token) e 3, 10 e 200–299 (permissão), ou HTTP 401, param na hora. Códigos 4, 17, 32, 613, 80000–80014 (limite de chamadas) e erros marcados `is_transient` são repetidos.

## Google Ads (anúncios)

Fontes: [`google-ads.ts`](../apps/server/src/adapters/google-ads.ts), [`ads.ts`](../apps/server/src/ads.ts).

API `v26`, com consultas em GAQL (a linguagem de consulta do Google Ads). Sem `GOOGLE_ADS_API_URL`, não há coleta.

**Autenticação:** OAuth. A cada coleta, o coletor troca o `GOOGLE_REFRESH_TOKEN` (autorização de longa duração) por um token de acesso, em `GOOGLE_OAUTH_TOKEN_URL`, com `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`. Conta em `GOOGLE_ADS_CUSTOMER_ID`; `GOOGLE_ADS_LOGIN_CUSTOMER_ID` quando o acesso passa por uma conta de administrador. O código não envia developer token nem define o escopo do OAuth, que vem da autorização já emitida.

**Escrita:** nenhuma. Os dois `POST` abaixo só leem.

| Chamada                                        | Uso                                                    |
| ---------------------------------------------- | ------------------------------------------------------ |
| `POST` no endereço de token                    | Obter o token de acesso.                               |
| `POST /v26/customers/{conta}/googleAds:search` | Três consultas: conta (moeda e fuso), gasto e compras. |

- **O que conta como compra:** `metrics.conversions` e `metrics.conversions_value` da categoria `PURCHASE`, com até 6 casas na contagem. A janela é a de cada ação de conversão da conta (`conversion_action`), não comparável com a da Meta.
- **Paginação:** `pageToken` e `nextPageToken`. Token repetido é erro, assim como resposta sem linhas e sem `fieldMask` (a lista de campos consultados).
- **Releitura:** 97 dias, contando hoje.
- **Erros:** `invalid_grant` (autorização expirada ou revogada), `invalid_client`, HTTP 401 e 403 param na hora. 429 e 5xx são repetidos. O token não é renovado no meio da coleta.

## Gravação dos anúncios

Comum a Meta e Google ([`ads.ts`](../apps/server/src/ads.ts)): todas as páginas são lidas antes de gravar; o período recoletado é substituído inteiro, em uma transação, em `campaign_snapshots`. Uma falha não apaga o que havia e não interrompe a outra plataforma nem a conciliação. As conversões das duas plataformas não devem ser somadas como vendas únicas.

## Google Sheets

O brief prevê um relatório em planilha privada de teste. **Não há adaptador**; só a variável `GOOGLE_SHEETS_SPREADSHEET_ID` no `.env.example`.

## Pendências

- Validar os quatro contratos em loja e contas de teste: formatos, paginação, limites e erros.
- A correção, como está, não funcionaria em um WooCommerce real para pedido cancelado ou em espera.
- O código aceita qualquer endereço nas variáveis `*_URL`, inclusive sem HTTPS. Decidir a exigência antes de usar credenciais reais.
- Renovação ou expiração do token da Meta e do refresh token do Google não têm tratamento além do registro de erro no worker.
- Não há recebimento de webhook (o brief pede webhook autenticado); a coleta é só por consulta periódica.
- Campanhas arquivadas ou removidas podem sumir na releitura ([README](../README.md#anúncios-da-meta-simulados)).
- Nenhum adaptador lê UTM ou click ID (marcas que ligam um pedido a um anúncio): não há como vincular venda a campanha.
