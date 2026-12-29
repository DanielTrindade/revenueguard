**Status: rascunho para implementar.** Projeto de portfólio orientado a resultado financeiro, não a uma interface conversacional. A tese: uma loja que investe em aquisição precisa saber quais vendas realmente recebeu, quais ficaram travadas e quais dados de conversão estão incorretos antes de tomar decisões de orçamento.

# RevenueGuard — integridade de receita para e-commerce

**Cliente-alvo:** pequenos e-commerces que anunciam na Meta e no Google e usam um checkout ou PSP externo. O responsável financeiro e o gestor de tráfego precisam conciliar informações que vivem em sistemas diferentes.

O problema não é falta de um chatbot. São pedidos pagos que continuam pendentes por falha de webhook, reembolsos que não aparecem no relatório, cobranças duplicadas, conversões registradas antes da confirmação do pagamento e receita atribuída a campanhas sem evidência suficiente.

RevenueGuard identifica essas divergências automaticamente, prioriza pelo impacto financeiro, gera uma fila de resolução e mostra se o problema foi de fato corrigido. O usuário não precisa sequer conversar com um agente.

## Exemplo hipotético

Um e-commerce registra 100 pedidos no dia. O PSP confirma 85 pagamentos, mas o ERP tem apenas 82 pedidos marcados como pagos. Três cobranças, totalizando R$ 1.200, aguardam investigação. A plataforma aponta os IDs correspondentes, a evidência do PSP e os eventos ausentes.

O responsável aprova o reprocessamento simulado. O serviço aplica a correção idempotente, comprova o resultado e atualiza o relatório financeiro. R$ 1.200 é o valor exposto à divergência, não uma economia ou receita incremental comprovada.

Separadamente, a Meta e o Google podem atribuir a mesma compra segundo regras diferentes. O sistema exibe a divergência e a metodologia, sem somar conversões atribuídas como vendas únicas. Só associa receita a uma campanha quando existir identificação confiável; o restante fica como não atribuído.

# O produto que entregaria

- **Monitor financeiro:** conciliação de pedidos, cobranças confirmadas, estornos, taxas e status de entrega; visão por dia e moeda.

- **Monitor de aquisição:** consulta de campanhas via Meta Marketing API (Insights), Google Ads API (GAQL) quando houver acesso, e comparação com receita observada. O Google Sheets API publica um relatório de exceções para um operador de teste.

- **Fila de exceções:** valor em risco, severidade, motivo, evidência, responsável e estado (aberta, em investigação, resolvida ou falso positivo).

- **Resolução segura:** reprocessar eventos somente mediante aprovação, com registro de antes/depois e prevenção de efeitos duplicados. No MVP, as operações mutáveis são feitas exclusivamente em simuladores.

- **Copiloto de causa raiz:** opcional, usa logs e regras documentadas para explicar achados e sugerir próximos passos. Números, classificação financeira e correções ficam sob regras determinísticas. Nada de LLM inventando saldos, alterando orçamento de anúncios ou movimentando dinheiro.

# Arquitetura proposta

Meta Insights + Google Ads/Sheets + simulador de checkout/PSP → adaptadores tipados → ingestão de eventos e snapshots → PostgreSQL → motor de conciliação → fila de exceções → painel operacional + relatório Google Sheets.

Stack: Node.js/TypeScript (NestJS ou Fastify), PostgreSQL, React/Next.js, Docker Compose, testes Vitest/Jest e, quando necessário, RabbitMQ. Começar com um monólito modular e um worker; não criar microsserviços sem necessidade.

O n8n dispara a coleta diária, chama serviços HTTP do backend, gera relatório no Sheets e alerta sobre novas exceções. Regras críticas ficam no código porque precisam de transações, idempotência, testes e auditoria. Se fizer sentido, comparar o fluxo simples n8n com um cron/worker TypeScript sob as mesmas condições. Não é necessário manter dois produtos.

## Modelo de dados mínimo

- `orders`, `payment_events`, `refunds`: identificadores externos, moeda, valor em centavos, data e status.

- `campaign_snapshots`: plataforma, conta, campanha, período, gasto e conversões reportadas; não misturar moedas nem janelas incompatíveis.

- `attribution_links`: origem UTM/click ID quando houver evidência autorizada e identificador interno da sessão/pedido. Sem atribuição inventada.

- `reconciliation_cases`: regra, referências das evidências, valor exposto, prioridade, estado e ação proposta.

- `resolution_audit`: quem aprovou, operação/idempotency key, resultado e data.

# MVP em quatro sprints curtas

## 1. Descoberta e base (4–6 horas)

- [ ] Definir um cliente fictício, seus três problemas prioritários e um processo manual de conciliação de referência.

- [ ] Criar repositório `revenueguard`, Docker Compose, banco, dados sintéticos e simulador HTTP de checkout/PSP, com pelo menos 100 pedidos e falhas conhecidas.

- [ ] Definir contratos dos adaptadores e regras de dinheiro, status, timezone e janela de análise.

- [ ] Implementar ingestão de eventos em um ledger imutável lógico, deduplicação e reprocessamento.

## 2. Integrações oficiais (4–8 horas)

- [ ] Configurar app Meta para leitura de Insights em conta de anúncios de teste ou autorizada; coletar dados de campanhas e tratar paginação, quotas e tokens. Se não houver acesso, usar fixtures claramente marcadas como simuladas e deixar conexão real pendente.

- [ ] Habilitar Google Sheets API em um projeto de desenvolvimento, fazer OAuth, atualizar relatório de exceções em planilha privada de teste de forma idempotente.

- [ ] Configurar Google Ads API no projeto e conta de teste, consultar campanhas com GAQL. Contas de teste não geram métricas reais de anúncios, então usar fixtures para testes de desempenho. Não comprar mídia nem usar conta de anunciante sem autorização.

- [ ] Montar workflow n8n mínimo: agenda → coleta HTTP → conciliação → relatório/alerta. Exportar o JSON sem segredos e documentar como reconstruir.

## 3. Motor de receita e produto (5–8 horas)

- [ ] Implementar as regras prioritárias: pagamento confirmado sem baixa no pedido; refund não refletido; evento duplicado; conversão indevida ou atribuição insuficiente.

- [ ] Construir tela de exceções com evidências, filtros, impacto financeiro, ação proposta e aprovação.

- [ ] Implementar resolução no simulador, retry limitado com backoff, idempotência e registro de auditoria.

- [ ] Testar erros 401/403/429, indisponibilidade, webhook fora de ordem, duplicidade e ausência de fonte. Não repetir uma operação incerta sem reconciliar o resultado.

## 4. Eval e piloto (4–6 horas)

- [ ] Criar dataset rotulado com 20–30 cenários esperados (incluindo casos sem problema e casos ambíguos) e testes de integração.

- [ ] Medir precisão e cobertura de alertas, tempo até detectar divergências, número de efeitos duplicados e tempo de resolução em comparação com uma checagem manual da mesma base.

- [ ] Se acrescentar IA, medir se as explicações citam evidência correta, abstêm-se quando não sabem e não sugerem ações fora da autorização. Comparar com explicação apenas por regras.

- [ ] Gravar demo em inglês de 3–5 minutos demonstrando uma falha de webhook, investigação, resolução e atualização do relatório. Se possível, validar com um dono de loja ou gestor de mídia, usando dados fictícios até receber autorização para um piloto real.

# Métricas de valor

- **Valor sob investigação:** soma dos valores de transações únicas com divergência em aberto, sem somar a mesma cobrança em múltiplos casos.

- **Valor reconciliado:** transações cujo status foi corrigido e confirmado pelas fontes. Não tratar automaticamente como receita recuperada.

- **Tempo de detecção:** intervalo entre ocorrência e alerta.

- **Tempo de resolução:** da abertura do caso até confirmação da correção.

- **Precisão/recall:** proporção de alertas que correspondem a divergências reais e proporção de divergências conhecidas detectadas; especificar denominadores e excluir casos ambíguos.

- **Receita líquida observada:** pagamentos confirmados menos reembolsos confirmados, conforme período, moeda e política definida; taxas apresentadas separadamente. ROAS só com atribuição explícita, jamais confundido com lucro.

Meta inicial de laboratório: zero efeitos duplicados nos testes, detectar todos os casos conhecidos de pagamento sem baixa e medir quanto tempo o processo automatizado poupa sobre a mesma base. Não prometer resultados comerciais nem usar números simulados como experiência profissional.

# Segurança e limites

Credenciais em secrets, escopos mínimos, webhook autenticado, logs sem PII, dados fictícios e ambientes isolados. Integrações externas inicialmente de leitura, com autorização e contas de teste. Não enviar eventos de conversão, alterar orçamento de campanhas, executar reembolso, criar cobrança ou corrigir sistemas reais no MVP. Uma etapa futura poderá integrar APIs de conversão ou executar mudanças reais somente com cliente autorizado, consentimento adequado, controle de acesso e verificação de efeitos. Verificar eventuais custos antes de habilitar serviços pagos.

# Por que isso combina com o teu perfil

Aproveita teu conhecimento de pagamentos, PSPs, webhooks, RabbitMQ, retries e idempotência para levar a automação a um resultado empresarial. Acrescenta experiência verificável com Meta, Google, n8n e IA aplicada, sem depender da criação de mais um chatbot ou de um dashboard decorativo. O produto vale pela integração, precisão dos dados e resolução auditável de problemas; a IA é uma camada auxiliar.

# Documentação oficial

- [Meta Marketing API — Ad Account Insights](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/)

- [Google Ads API — Reporting e GAQL](https://developers.google.com/google-ads/api/docs/reporting/overview?hl=en)

- [Google Ads — contas de teste](https://developers.google.com/google-ads/api/docs/best-practices/test-accounts)

- [Google Ads — acesso à API](https://developers.google.com/google-ads/api/docs/api-policy/developer-token)

- [Google Sheets API — Node.js quickstart](https://developers.google.com/workspace/sheets/api/quickstart/nodejs)

- [Google Sheets — leitura e escrita de valores](https://developers.google.com/workspace/sheets/api/guides/values)

- [n8n — Docker Compose](https://docs.n8n.io/deploy/host-n8n/install-options/install-using-docker-compose.md)
