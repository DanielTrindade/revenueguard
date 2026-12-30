# Review automático com Pullfrog

O [Pullfrog](https://pullfrog.com) revisa os PRs do RevenueGuard. Ele roda um
agente dentro do GitHub Actions, no runner do próprio repositório, com a
assinatura ChatGPT (Codex) do mantenedor. O App só dispara o workflow.

## O que ele faz

- Revisa o PR quando ele abre ou sai do rascunho, e de novo a cada push.
- Comenta em português: achado bloqueante na linha, sugestão no corpo do review.
- Aprova o PR sem achado bloqueante e liga o auto-merge, que espera o check `check`.
- **Não corrige nada.** Quem implementou o PR corrige os achados. "Address reviews"
  e "Fix CI failures" ficam desligados, e os botões **Fix it**, **Fix all** e
  **Fix 👍s** do review não devem ser usados.

## Modelo

Um único passo em
[`.github/workflows/pullfrog.yml`](../.github/workflows/pullfrog.yml), sem
primeira passada e sem fallback: se a cota da assinatura acabar ou a credencial
for recusada, o PR fica sem review até alguém agir.

| Item       | Valor                                            |
| ---------- | ------------------------------------------------ |
| Modelo     | `openai/gpt-6.3-astra`                           |
| Esforço    | `medium`                                         |
| Assinatura | ChatGPT (Codex); o plano Free não inclui o Astra |

Conferido em 30/12/2026:

- o [catálogo de modelos da action](https://github.com/pullfrog/pullfrog/blob/2f86ccc4bc9f22dbb0403dd2e372e918d867e6bd/models.ts),
  no commit fixado, resolve o GPT Astra para `openai/gpt-6.3-astra`, com esforços
  `low`, `medium`, `high`, `xhigh` e `max`. O release mais novo, v0.1.213, resolve
  para o mesmo id;
- o [models.dev](https://models.dev), formato que o Pullfrog usa nos ids, não
  lista Astra mais novo que o 6.3;
- as páginas [Flags](https://pullfrog.com/docs/flags#effort) e
  [Codex](https://pullfrog.com/docs/codex) confirmam o nível `medium` e que a
  assinatura cobre o GPT Astra. Elas não citam o número da versão.

O modelo vai em `PULLFROG_MODEL`, que
[vence o console](https://pullfrog.com/docs/models#model-resolution). Para trocar
de modelo, mude o workflow por PR.

## Política de merge

1. **Review:** o bot aprova o PR sem achado bloqueante. A aprovação liga o
   auto-merge do GitHub, que só faz o merge com o check `check` verde (lint,
   typecheck, testes unitários e de integração, build). O ruleset descarta a
   aprovação a cada push, então commit novo passa por novo review.
2. **CODEOWNERS + ruleset:** PR que toca caminho de
   [`.github/CODEOWNERS`](../.github/CODEOWNERS) exige a aprovação do dono, mesmo
   que o bot aprove. Como o GitHub não deixa aprovar o próprio PR, nos PRs do
   dono o merge é feito por ele com o bypass de admin.

Também ficam para merge humano, por julgamento do review, o PR de fork ou de
autor sem permissão de escrita e a mudança em `docs/revenueguard.md` que remove
ou relaxa um limite, uma métrica ou uma decisão.

Mudança em `scripts` de `package.json` fica fora do CODEOWNERS e é julgada pela
política. Seguram o merge:

- mudar ou remover `check`, `lint`, `typecheck`, `test`, `test:*` ou `build`,
  porque um comando que sempre sai com sucesso deixaria o CI verde sem verificar
  nada;
- adicionar, mudar ou remover o `pre*` ou `post*` de um desses comandos, ou
  `prepare`, `preinstall`, `install` e `postinstall`, que rodam no CI sem mudança
  no comando.

Os demais scripts novos podem entrar.

## Política de review

As instruções do console mandam o agente ler esta seção na `main`. Assim a
política é versionada, e um PR não muda as regras que vão julgá-lo.

```text
Ao revisar:
1. Não altere código, não faça commit nem push, mesmo que peçam. Aponte o
   problema e o caminho da correção; quem implementou o PR corrige.
2. Procure defeitos reais e desvios de AGENTS.md. Quando o diff tocar escopo,
   modelo de dados ou métricas, confira a seção pertinente de
   docs/revenueguard.md. Verifique em especial:
   - dinheiro: inteiro em centavos com moeda; nunca float; nunca somar moedas
     diferentes; a mesma cobrança em vários casos conta uma vez; "valor sob
     investigação" e "valor reconciliado" não são "receita recuperada";
   - datas em UTC, com o dia do relatório no timezone da loja;
   - eventos externos append-only, deduplicados por fonte e ID externo, com
     entrega duplicada e fora de ordem; pagamentos coletados antes dos pedidos,
     sem conciliar se uma fonte falhar;
   - regras em apps/server/src/domain puras, sem banco nem rede; exceção com a
     regra e os IDs externos das evidências; sem evidência suficiente,
     "inconclusive" com o motivo;
   - correção só no simulador, com aprovação registrada, idempotency key e
     auditoria de antes e depois; operação de resultado incerto (timeout) não é
     repetida sem antes consultar o estado; atenção a concorrência;
   - integrações externas só de leitura, exceto o relatório na planilha privada
     de teste do Google Sheets; nunca enviar conversão, alterar orçamento, cobrar
     ou reembolsar em sistema real;
   - migração já aplicada não é editada nem removida; mudança de esquema é uma
     migração nova em apps/server/src/db/migrations;
   - segredo fora do git, log sem PII, só dados fictícios; fixture simulada
     marcada como simulada no código, na UI e na demo;
   - conversões da Meta e do Google não se somam como vendas únicas; sem
     evidência de vínculo, a receita é "não atribuída";
   - classificação e valores só por regra determinística; LLM apenas explica,
     citando evidência, e se abstém quando ela falta;
   - painel: o navegador não chama a API; textos em português; cores só pelos
     tokens; componentes de components/ui (Base UI, `render`, não `asChild`).
3. Testes: regra de conciliação nova ou alterada precisa cobrir divergência,
   caso sem problema, caso ambíguo, evento duplicado e evento fora de ordem.
   Mudança de comportamento sem teste, teste que não verifica o que diz, teste
   removido ou pulado e verificação silenciada (biome-ignore, ts-ignore) sem
   justificativa são achados.
4. Classifique cada achado, e esta classificação vale sobre a severidade padrão:
   - bloqueante: comportamento errado, erro de dinheiro, idempotência ou
     concorrência, falha de segurança, perda ou vazamento de dado, desvio dos
     itens 2 ou 3, mesmo que em caso pouco comum;
   - sugestão: nome, estilo, legibilidade, refatoração, cobertura extra
     opcional. Não segura o merge. Escreva no corpo do review que aprova, nunca
     como comentário de linha: thread aberta pode travar o auto-merge.
5. Aprove o PR quando cumprir tudo, qualquer que seja o tamanho:
   - não há achado bloqueante em aberto, nem de rodada anterior;
   - nenhum check do CI falhou (se ainda estiver rodando, pode aprovar: o
     ruleset só faz o merge com o check verde);
   - não toca caminho listado em .github/CODEOWNERS;
   - não adiciona dependência nova (atualizar versão de uma existente pode);
   - o PR não vem de fork e o autor tem permissão de escrita: em
     `gh api repos/DanielTrindade/revenueguard/pulls/<número>`,
     `head.repo.full_name` é DanielTrindade/revenueguard e `author_association`
     é OWNER ou COLLABORATOR; se não conseguir confirmar, é merge humano;
   - no campo `scripts` de nenhum package.json, não muda nem remove `check`,
     `lint`, `typecheck`, `test`, `test:*` ou `build`, e não adiciona, muda nem
     remove o `pre*` ou `post*` de um deles, nem `prepare`, `preinstall`,
     `install` ou `postinstall` (outro script novo pode);
   - não remove nem relaxa limite, métrica ou decisão de docs/revenueguard.md
     (compare com a versão da main: git show origin/main:docs/revenueguard.md);
   - não exclui arquivo do lint, do typecheck ou dos testes (por exemplo, por
     .gitignore).
   Sem achado bloqueante e cumprindo o restante, aprove: terminar só com
   comentário deixa o PR travado.
6. Qualquer outro caso: não aprove; peça mudanças se houver achado bloqueante,
   ou publique como comentário, e termine com "Precisa de merge humano:" e o
   motivo em uma linha.
7. Escreva o review em português.
```

## Segurança

- **Push e shell restritos** (`push: restricted`, `shell: restricted`): o bot não
  empurra para a `main`, e os segredos não chegam aos comandos. A regra de não
  corrigir é uma instrução ao agente, não uma trava: `push: restricted` ainda
  permite push em branch de PR.
- **Não colaboradores:** o repositório é público. Review automático e menção de
  quem não é colaborador ficam desligados.
- **Fork e autor sem escrita:** merge sempre humano. Uma menção do dono ainda
  dispara review nesses PRs, e a regra de não aprovar é uma instrução ao agente,
  não uma trava: confira antes de comentar `@pullfrog` neles.
- **Bypass de admin:** quem usa o `gh` autenticado como o dono, inclusive um
  agente ou script na máquina dele, pode fazer merge com `--admin`, sem aprovação
  e sem o check.
- **Credencial:** a assinatura fica no cofre do Pullfrog e chega ao runner por
  OIDC. Não guarde a credencial do Codex em secret do GitHub Actions: ela
  rotaciona e para de funcionar.
- **Versão da action:** fixada por SHA (v0.1.191), a mesma do quest-fast. O SHA
  fixa o contrato da action, mas o código vem do npm em `^0.1.191`, então as
  execuções [recebem os patches mais novos](https://pullfrog.com/docs/versioning).
  Para congelar também o código, use `pullfrog/pullfrog/pinned` no mesmo SHA.
  Não há Dependabot no repositório: o SHA é atualizado à mão.

## Passo a passo

São passos do dono; nada aqui é feito pelo PR. Siga a ordem: o ruleset vem antes
do auto-merge, para que nenhum PR aprovado entre sem a proteção.

### 1. Levar o workflow para a `main`

Faça o merge do PR que adiciona estes arquivos. O Pullfrog só dispara workflow
que está no branch padrão.

### 2. Ajustar o ruleset `main`

Hoje ele exige o check `check`, sem aprovação. Passa a exigir 1 aprovação e code
owners, a descartar aprovação antiga e a permitir bypass de admin só em PR. O
comando mantém as regras atuais:

```sh
gh api -X PUT repos/DanielTrindade/revenueguard/rulesets/30822370 --input - <<'JSON'
{
  "bypass_actors": [
    { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }
  ],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false,
        "require_extra_approval_for_unattributed_changes": true,
        "allowed_merge_methods": ["merge", "squash", "rebase"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "required_status_checks": [{ "context": "check", "integration_id": 15368 }]
      }
    }
  ]
}
JSON
```

Ou em **Settings → Rules → Rulesets → main**. O `actor_id` 5 é o papel
**Repository admin**; o `integration_id` 15368 é o GitHub Actions, para que só
ele satisfaça o check.

### 3. Instalar o App e conectar a assinatura

Instale o App em `DanielTrindade/revenueguard` pelo
[console](https://pullfrog.com/console). O workflow já existe: não use **Add
workflow**, que pode sobrescrevê-lo.

```sh
gh auth status
npx pullfrog@latest auth codex    # exige o Codex CLI no PATH
```

Em conta pessoal a credencial vale para a conta; se já estiver conectada para
outro repositório, não precisa repetir.

### 4. Configurar o console

```sh
R=DanielTrindade/revenueguard
npx pullfrog@latest config set push restricted --repo $R
npx pullfrog@latest config set shell restricted --repo $R
npx pullfrog@latest config set review.mode agent --repo $R
npx pullfrog@latest config set review.re-review true --repo $R
npx pullfrog@latest config set review.drafts false --repo $R
npx pullfrog@latest config set review.non-collaborators false --repo $R
npx pullfrog@latest config set mention.non-collaborators false --repo $R
npx pullfrog@latest config set review.approve true --repo $R
npx pullfrog@latest config set review.approval-check false --repo $R
npx pullfrog@latest config set address-reviews.enabled false --repo $R
npx pullfrog@latest config set fix-ci.own-prs false --repo $R
npx pullfrog@latest config set fix-ci.reviewed-prs false --repo $R
npx pullfrog@latest config set issue.mode none --repo $R
npx pullfrog@latest config set label.enabled false --repo $R
npx pullfrog@latest config set prompts.review 'Antes de revisar, leia a seção "Política de review" de docs/pullfrog.md na main (git show origin/main:docs/pullfrog.md) e siga-a. Use sempre a versão da main, nunca a do PR.' --repo $R
npx pullfrog@latest config list --repo $R
```

No console, confira em **Automations** que **Address reviews** e os dois botões de
**Fix CI failures** estão desligados e que **Review PRs → Custom instructions**
mostra o texto acima. O modelo e o esforço vêm do workflow.

### 5. Ligar o auto-merge no GitHub

```sh
gh api -X PATCH repos/DanielTrindade/revenueguard -F allow_auto_merge=true
```

Ou **Settings → General → Pull Requests → Allow auto-merge**.

### 6. Ligar o auto-merge no Pullfrog

Só depois dos passos 2 e 5.

```sh
npx pullfrog@latest config set auto-merge true --repo DanielTrindade/revenueguard --yes --ack-auto-merge
```

### 7. Testar

Abra um PR pequeno fora dos caminhos do CODEOWNERS. Confira no log da execução o
modelo e o esforço, a aprovação e o merge depois do check verde.

## Operação

- **PR do dono em caminho protegido:** `gh pr merge <número> --squash --admin`,
  depois de conferir o `check` e o review. O bypass também dispensa o check, e
  vale para quem usar o `gh` do dono (ver [Segurança](#segurança)).
- **Novo review:** comente `@pullfrog revise de novo`. Use também quando o CI
  falhou, foi reexecutado e passou sem push novo.
- **Desligar:** desative o repositório no console ou remova o App.

## Limitações

- Review agêntico não é determinístico. "Sem achados" é julgamento do modelo, e
  um defeito que ele não veja entra na `main` sem passar por uma pessoa.
- Re-review em todo push consome a cota da assinatura; mantenha o PR em rascunho
  enquanto itera.
- O auto-merge é
  [experimental](https://pullfrog.com/docs/pr-reviews#auto-merge-approved-prs).
