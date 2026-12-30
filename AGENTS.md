# RevenueGuard

Conciliação de receita para pequenos e-commerces: compara pedidos, PSP e mídia paga (Meta/Google), abre exceções priorizadas por valor e comprova a correção. Projeto de portfólio; não é chatbot nem dashboard decorativo.

Brief completo: `docs/revenueguard.md`. Consulte a seção pertinente antes de mudar escopo, modelo de dados ou métricas.

## Stack e comandos

- `apps/simulator`: imita WooCommerce e Mercado Pago com dados fictícios e gabarito.
- `apps/server`: coleta, ledger, regras, worker e API. As regras em `src/domain` são funções puras, sem banco nem rede.
- `apps/web`: painel; o servidor dele lê `GET /cases` e envia a correção aprovada a `POST /cases/:id/corrections`. O navegador não chama a API.

Decidido: monólito modular + um worker, TypeScript, Fastify, Next.js com shadcn/ui, PostgreSQL (também como fila no MVP, sem RabbitMQ), Vitest, Biome, pnpm, Node 24.

- `pnpm dev`: app web em desenvolvimento.
- `pnpm build`: build de produção.
- `pnpm check`: lint, typecheck e testes. Rode antes de concluir qualquer mudança.
- `pnpm test <arquivo>`: um único arquivo de teste.
- `pnpm test:integration`: ciclo completo contra o PostgreSQL, em um banco descartável. Rode ao mexer em `apps/server`.
- `pnpm db:migrate`, `pnpm simulator`, `pnpm worker --once`, `pnpm api`: rodam o fluxo local.
- `pnpm db:rebuild`: refaz `orders` e `payments` a partir de `source_events`.
- `pnpm lint:fix`: formata e corrige.
- `pnpm db:up` / `pnpm db:down`: PostgreSQL local.

## Interface

- Antes de criar um componente, use ou componha os de `apps/web/src/components/ui`. Para adicionar: `cd apps/web && pnpm dlx shadcn@latest add <nome>`.
- `components/ui` é código gerado: evite editar e nunca sobrescreva com `--overwrite` sem revisar o diff. Composições do produto ficam em `apps/web/src/components`.
- Primitivos são Base UI (estilo `base-nova`), não Radix: use `render`, não `asChild`.
- Cores só pelos tokens de `globals.css` (`bg-background`, `text-muted-foreground`), sem valores soltos. Tema claro e escuro.
- Textos da interface em português.

## Regras de domínio

- Dinheiro: inteiro em centavos + moeda. Nunca float; nunca somar moedas diferentes.
- Datas: armazenar em UTC; o timezone da loja define o dia do relatório.
- Eventos externos são append-only e deduplicados por fonte + ID externo. Assuma entrega duplicada e fora de ordem.
- Colete pagamentos antes dos pedidos e não concilie se uma das fontes falhar; senão surgem divergências falsas.
- Sem evidência suficiente, a regra devolve `inconclusive` com o motivo, em vez de abrir um caso.
- Migração já aplicada não se edita; crie outra em `apps/server/src/db/migrations`.
- Toda exceção referencia a regra e as evidências (IDs externos) que a geraram.
- A mesma cobrança em vários casos conta uma só vez no valor sob investigação.
- "Valor sob investigação", "valor reconciliado" e "receita recuperada" são coisas distintas. Não apresente as duas primeiras como a terceira.
- Meta e Google fazem parte do MVP: a pergunta é quanto da receita atribuída tem pagamento confirmado.
- Conversões da Meta e do Google não se somam como vendas únicas. Sem evidência de vínculo, a receita é "não atribuída".
- Classificação e valores vêm de regras determinísticas. LLM só explica, citando evidência, e se abstém quando ela falta.

## Limites de segurança

- Integrações externas são somente leitura. Única exceção: o relatório na planilha privada de teste do Google Sheets.
- Correções só no simulador, com aprovação registrada, idempotency key e auditoria de antes/depois.
- Resultado incerto (ex.: timeout): consulte o estado antes de repetir a operação.
- Nunca enviar conversões, alterar orçamento, cobrar ou reembolsar em sistema real.
- Segredos fora do git. Logs sem PII. Dados fictícios.
- Fixtures simuladas devem estar marcadas como simuladas no código, na UI e na demo.

## Como trabalhar

- Entregue fatias verticais: ingestão → regra → exceção → resolução. A primeira é "pagamento confirmado sem baixa no pedido".
- Cada regra de conciliação precisa de testes para: divergência, caso sem problema, caso ambíguo, evento duplicado e fora de ordem.
- Pedidos e pagamentos são verificados a cada poucos minutos; anúncios, uma vez por dia. Agendamento, coleta e alertas ficam no worker; não adicione ferramenta externa de automação.
- Antes de propor uma feature, diga qual decisão ou perda financeira do cliente ela muda. Se nenhuma, não proponha.
- Separe fato, hipótese e dado simulado em textos para cliente ou portfólio.

## Git

- Branch curta a partir da `main` e PR; a `main` não recebe push direto.
- Commits no formato Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`).
- Nenhuma referência a ferramentas ou assistentes de IA em commits, PRs, código ou docs: sem "generated with", sem coautoria e sem link.
- Única exceção: `.github/workflows/pullfrog.yml` e `docs/pullfrog.md` nomeiam o serviço de review e o modelo, porque a configuração exige.

## Economia de contexto

- Localize com busca e leia só o trecho necessário; evite abrir inteiros lockfiles, fixtures e logs.
- Rode primeiro o teste do arquivo alterado; a suíte completa, ao final.
- Filtre saídas longas, preservando os erros e o código de saída.
- Não economize leitura em dinheiro, idempotência, concorrência ou segurança: leia o código real, não um resumo.
- Planeje antes de mudar o motor de conciliação, o ledger de eventos ou o fluxo de resolução.
- Ao resumir a sessão, preserve decisões e motivos, arquivos alterados, testes falhando com o erro exato e próximos passos.
