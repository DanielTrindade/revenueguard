import { CorrectionAction } from '@/components/correction-action';
import { CorrectionHistory } from '@/components/correction-history';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ExceptionCase } from '@/lib/cases';
import { attemptKey, attribution, unfinishedAttempt } from '@/lib/corrections';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ATTRIBUTION } from '@/lib/labels';

export function ResolvedCaseCard({ item }: { item: ExceptionCase }) {
  const { label, description } = ATTRIBUTION[attribution(item)];
  const open = unfinishedAttempt(item.corrections);
  return (
    <Card className="wrap-anywhere">
      <CardHeader className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-32 flex-1">
          <CardTitle>
            <h3>Pedido {item.orderId}</h3>
          </CardTitle>
          <CardDescription>Pagamento {item.paymentId}</CardDescription>
        </div>
        <div className="ml-auto flex max-w-full flex-col items-end gap-1">
          <span className="font-semibold text-lg tabular-nums">
            {formatMoney(item.exposedCents, item.currency)}
          </span>
          {/* No celular o selo longo quebra, para o valor continuar ao lado do título. */}
          <Badge
            variant={attribution(item) === 'reconciled' ? 'secondary' : 'outline'}
            className="h-auto max-w-36 whitespace-normal text-right sm:max-w-none"
          >
            {label}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p>
          {item.resolvedAt && `Resolvido em ${formatDateTime(item.resolvedAt)}. `}
          {description}
          {item.reconciledCents !== null &&
            item.reconciledCents < item.exposedCents &&
            ` Reconciliado ${formatMoney(item.reconciledCents, item.currency)}, descontado o reembolso.`}
        </p>
        {/* Uma tentativa em aberto pode ser encerrada mesmo com o caso já resolvido. */}
        <CorrectionAction
          caseId={item.id}
          attemptKey={attemptKey(item.id, item.corrections)}
          orderId={item.orderId}
          amount={formatMoney(item.exposedCents, item.currency)}
          cancelled={false}
          consult={open}
          canOffer={false}
          title={open && 'Tentativa sem resultado confirmado'}
          explanation={
            open &&
            'O caso já saiu da fila, mas esta tentativa segue em aberto. Consulte com a mesma chave; nenhuma nova escrita é feita.'
          }
          appliedState={item.reconciledCents === null ? 'applied_unconfirmed' : 'confirmed'}
        />
        <CorrectionHistory item={item} />
      </CardContent>
    </Card>
  );
}
