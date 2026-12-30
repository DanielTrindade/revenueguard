import type { Metadata } from 'next';
import { connection } from 'next/server';
import { ApiError } from '@/components/api-error';
import { PanelMessage } from '@/components/panel-message';
import { PanelShell } from '@/components/panel-shell';
import { Reconciled } from '@/components/reconciled';
import { ResolvedCaseCard } from '@/components/resolved-case-card';
import { apiUrl, loadResolved } from '@/lib/cases';

export const metadata: Metadata = { title: 'Resolvidos' };

export default async function Resolved() {
  await connection();
  const result = await loadResolved(apiUrl());
  return (
    <PanelShell view="resolved">
      {!result.ok ? (
        <ApiError result={result} />
      ) : result.data.cases.length === 0 ? (
        <PanelMessage title="Nenhum caso resolvido">
          Um caso aparece aqui quando a coleta deixa de encontrar a divergência.
        </PanelMessage>
      ) : (
        <>
          <Reconciled amounts={result.data.reconciled} />
          <section className="flex flex-col gap-3">
            <h2 className="font-medium text-lg">Casos resolvidos ({result.data.cases.length})</h2>
            <ol className="flex flex-col gap-3">
              {result.data.cases.map((item) => (
                <li key={item.id}>
                  <ResolvedCaseCard item={item} />
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </PanelShell>
  );
}
