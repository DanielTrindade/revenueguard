import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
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
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Pagamento</TableHead>
                  <TableHead>Motivo</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {run.inconclusive.map(({ paymentId, reason }) => (
                  <TableRow key={paymentId}>
                    <TableCell className="tabular-nums">{paymentId}</TableCell>
                    <TableCell className="whitespace-normal">{inconclusiveLabel(reason)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  );
}
