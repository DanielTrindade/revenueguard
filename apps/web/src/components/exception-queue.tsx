import { CaseCard } from '@/components/case-card';
import { LastRun } from '@/components/last-run';
import { PanelMessage } from '@/components/panel-message';
import { UnderInvestigation } from '@/components/under-investigation';
import { type CasesResult, panelState } from '@/lib/cases';

export function ExceptionQueue({ result, now }: { result: CasesResult; now: Date }) {
  const state = panelState(result);
  if (!result.ok) {
    return (
      <PanelMessage role="alert" title="Não foi possível consultar as exceções">
        {result.error} A fila é desconhecida: pode haver pedidos pagos sem baixa. Confira se a API
        está no ar (pnpm api) e recarregue a página.
      </PanelMessage>
    );
  }

  const { cases, underInvestigation, lastRun } = result.data;
  return (
    <>
      <UnderInvestigation amounts={underInvestigation} />
      {state === 'never_checked' && (
        <PanelMessage title="Nenhuma verificação feita">
          Os pedidos e pagamentos ainda não foram conciliados. Rode pnpm worker --once e recarregue
          a página.
        </PanelMessage>
      )}
      {state === 'no_cases' && (
        <PanelMessage title="Nenhum caso aberto">
          A última verificação não deixou casos abertos.
        </PanelMessage>
      )}
      {state === 'cases' && (
        <section className="flex flex-col gap-3">
          <h2 className="font-medium text-lg">Casos abertos ({cases.length})</h2>
          <p className="text-muted-foreground text-sm">
            Trate na ordem da lista: pedidos cancelados primeiro, depois os de maior valor.
          </p>
          <ol className="flex flex-col gap-3">
            {cases.map((item, index) => (
              <li key={item.id}>
                <CaseCard item={item} position={index + 1} now={now} />
              </li>
            ))}
          </ol>
        </section>
      )}
      {lastRun && <LastRun run={lastRun} now={now} />}
    </>
  );
}
