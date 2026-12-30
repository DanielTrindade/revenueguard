import { CorrectionAction } from '@/components/correction-action';
import { CorrectionHistory } from '@/components/correction-history';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type { ExceptionCase } from '@/lib/cases';
import { attemptKey, attribution, unfinishedAttempt } from '@/lib/corrections';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ATTRIBUTION } from '@/lib/labels';

export function ResolvedCaseCard({ item }: { item: ExceptionCase }) {
  const { label, description } = ATTRIBUTION[attribution(item)];
  const open = unfinishedAttempt(item.corrections);
  return (
    <Card className="wrap-anywhere">
      <CardHeader className="has-data-[slot=card-description]:grid-rows-[auto_1fr]">
        <CardTitle>
          <h3>Pedido {item.orderId}</h3>
        </CardTitle>
        <CardDescription>Pagamento {item.paymentId}</CardDescription>
        <CardAction className="flex flex-col items-end gap-1">
          <span className="font-semibold text-lg tabular-nums">
            {formatMoney(item.exposedCents, item.currency)}
          </span>
          <Badge variant={attribution(item) === 'reconciled' ? 'secondary' : 'outline'}>
            {label}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p>
          {item.resolvedAt && `Resolvido em ${formatDateTime(item.resolvedAt)}. `}
          {description}
        </p>
        {/* Uma tentativa em aberto pode ser encerrada mesmo com o caso já resolvido. */}
        <CorrectionAction
          caseId={item.id}
          attemptKey={attemptKey(item.id, item.corrections)}
          orderId={item.orderId}
          amount={formatMoney(item.exposedCents, item.currency)}
          cancelled={false}
          consult={open}
          blocked
          resolved={item.resolution === 'order_settled'}
        />
        <CorrectionHistory item={item} />
      </CardContent>
    </Card>
  );
}
