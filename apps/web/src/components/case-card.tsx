import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ExceptionCase } from '@/lib/cases';
import { formatDateTime, formatElapsed, formatMoney } from '@/lib/format';
import {
  caseReason,
  inconclusiveLabel,
  methodLabel,
  orderStatusLabel,
  PRIORITY_LABEL,
  paymentStatusLabel,
} from '@/lib/labels';

export function CaseCard({
  item,
  position,
  now,
  staleReason,
}: {
  item: ExceptionCase;
  position: number;
  now: Date;
  /** Preenchido quando a última verificação não conseguiu reavaliar o caso. */
  staleReason: string | undefined;
}) {
  const { payment, order } = item.evidence;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3>
            {position}. Pedido {item.orderId}
          </h3>
        </CardTitle>
        <CardDescription>Pagamento {item.paymentId}</CardDescription>
        <CardAction className="flex flex-col items-end gap-1">
          <span className="font-semibold text-lg tabular-nums">
            {formatMoney(item.exposedCents, item.currency)}
          </span>
          {item.status === 'investigating' && <Badge variant="outline">Em investigação</Badge>}
          <Badge variant={item.priority === 'critical' ? 'destructive' : 'secondary'}>
            {PRIORITY_LABEL[item.priority]}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {staleReason && (
          <div className="flex flex-col items-start gap-1 rounded-lg border border-destructive p-3">
            <Badge variant="destructive">Evidência desatualizada</Badge>
            <p>
              A última verificação não conseguiu reavaliar este caso:{' '}
              {inconclusiveLabel(staleReason)}
            </p>
            <p>O motivo e os status abaixo são anteriores a ela e podem não valer mais.</p>
          </div>
        )}
        <p>
          {staleReason && 'Na avaliação anterior: '}
          {caseReason(item)}
        </p>
        <p className="text-muted-foreground">
          Aprovação ou última atualização do pagamento {formatElapsed(item.occurredAt, now)}.
        </p>
        <Table aria-label={`Evidências do pedido ${item.orderId}`}>
          <TableHeader>
            <TableRow>
              <TableHead>Evidência</TableHead>
              <TableHead>ID externo</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Método</TableHead>
              <TableHead>Data</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Pagamento (Mercado Pago)</TableCell>
              <TableCell className="tabular-nums">{payment.id}</TableCell>
              <TableCell>{paymentStatusLabel(payment.status)}</TableCell>
              <TableCell>{methodLabel(payment.method)}</TableCell>
              <TableCell>Aprovação ou atualização em {formatDateTime(item.occurredAt)}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>Pedido (WooCommerce)</TableCell>
              <TableCell className="tabular-nums">{order.id}</TableCell>
              <TableCell>{orderStatusLabel(order.status)}</TableCell>
              <TableCell>—</TableCell>
              <TableCell>Atualizado em {formatDateTime(order.updatedAt)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
