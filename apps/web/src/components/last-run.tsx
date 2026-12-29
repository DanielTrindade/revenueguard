import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CasesResponse } from '@/lib/cases';
import { formatDateTime, formatElapsed } from '@/lib/format';
import { inconclusiveLabel } from '@/lib/labels';

export function LastRun({ run, now }: { run: NonNullable<CasesResponse['lastRun']>; now: Date }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Última verificação</h2>
        </CardTitle>
        <CardDescription>
          {formatDateTime(run.finishedAt)} (horário de Brasília),{' '}
          {formatElapsed(run.finishedAt, now)}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {run.inconclusive.length === 0 ? (
          <p>Nenhum pagamento inconclusivo.</p>
        ) : (
          <>
            <h3 className="font-medium">Pagamentos inconclusivos</h3>
            <p className="text-muted-foreground">
              Falta evidência para afirmar que há divergência nestes pagamentos.
            </p>
            <ul className="divide-y">
              {run.inconclusive.map(({ paymentId, reason }) => (
                <li
                  key={paymentId}
                  className="grid gap-x-4 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
                >
                  <span className="wrap-anywhere tabular-nums">Pagamento {paymentId}</span>
                  <span className="wrap-anywhere">{inconclusiveLabel(reason)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
