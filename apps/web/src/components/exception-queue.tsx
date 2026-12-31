import { ApiError } from '@/components/api-error';
import { CaseCard } from '@/components/case-card';
import { Command } from '@/components/command';
import { FilteredQueue } from '@/components/filtered-queue';
import { LastRun } from '@/components/last-run';
import { PanelMessage } from '@/components/panel-message';
import { StaleRunWarning } from '@/components/stale-run-warning';
import { UnderInvestigation } from '@/components/under-investigation';
import { type CasesResult, isRunStale, panelState, staleEvidenceReason } from '@/lib/cases';
import { propose, readAfterCollection } from '@/lib/corrections';

export function ExceptionQueue({ result, now }: { result: CasesResult; now: Date }) {
  const state = panelState(result, now);
  if (!result.ok) return <ApiError result={result} />;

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
        <FilteredQueue
          entries={cases.map((item, index) => ({
            id: item.id,
            priority: item.priority,
            currency: item.currency,
            rule: item.rule,
            card: (
              <CaseCard
                item={item}
                position={index + 1}
                now={now}
                staleReason={staleEvidenceReason(item, lastRun)}
                newerRead={readAfterCollection(item, lastRun)}
                proposal={propose(item, {
                  staleReason: staleEvidenceReason(item, lastRun),
                  lastRun,
                  cases,
                })}
              />
            ),
          }))}
        />
      )}
      {lastRun && <LastRun run={lastRun} now={now} />}
    </>
  );
}
