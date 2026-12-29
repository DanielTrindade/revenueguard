import { CaseCard } from '@/components/case-card';
import { Command } from '@/components/command';
import { LastRun } from '@/components/last-run';
import { PanelMessage } from '@/components/panel-message';
import { StaleRunWarning } from '@/components/stale-run-warning';
import { UnderInvestigation } from '@/components/under-investigation';
import { type CasesResult, isRunStale, panelState, staleEvidenceReason } from '@/lib/cases';

export function ExceptionQueue({ result, now }: { result: CasesResult; now: Date }) {
  const state = panelState(result, now);
  if (!result.ok) {
    return (
      <PanelMessage error title="Não foi possível consultar as exceções">
        {result.error} A fila é desconhecida: pode haver pedidos pagos sem baixa.{' '}
        {result.answered ? (
          <>
            Para ver o detalhe do erro, abra <Command>GET /cases</Command> na API
          </>
        ) : (
          <>
            Confira se a API está no ar (<Command>pnpm api</Command>)
          </>
        )}{' '}
        e recarregue a página.
      </PanelMessage>
    );
  }

  const { cases, underInvestigation, lastRun } = result.data;
  return (
    <>
      {lastRun && isRunStale(lastRun.finishedAt, now) && (
        <StaleRunWarning finishedAt={lastRun.finishedAt} now={now} />
      )}
      <UnderInvestigation amounts={underInvestigation} />
      {state === 'never_checked' && (
        <PanelMessage title="Nenhuma verificação feita">
          Os pedidos e pagamentos ainda não foram conciliados. Rode{' '}
          <Command>pnpm worker --once</Command> e recarregue a página.
        </PanelMessage>
      )}
      {state === 'no_cases' && (
        <PanelMessage title="Nenhum caso aberto ou em investigação">
          A última verificação não deixou casos pendentes.
        </PanelMessage>
      )}
      {state === 'no_cases_stale' && (
        <PanelMessage title="Situação atual desconhecida">
          A última verificação não deixou casos pendentes, mas está atrasada: pode haver pedidos
          pagos sem baixa que ainda não foram vistos.
        </PanelMessage>
      )}
      {state === 'cases' && (
        <section className="flex flex-col gap-3">
          <h2 className="font-medium text-lg">Casos pendentes ({cases.length})</h2>
          <p className="text-muted-foreground text-sm">
            Trate na ordem da lista: pedidos cancelados primeiro, depois os de maior valor.
          </p>
          <ol className="flex flex-col gap-3">
            {cases.map((item, index) => (
              <li key={item.id}>
                <CaseCard
                  item={item}
                  position={index + 1}
                  now={now}
                  staleReason={staleEvidenceReason(item, lastRun)}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
      {lastRun && <LastRun run={lastRun} now={now} />}
    </>
  );
}
