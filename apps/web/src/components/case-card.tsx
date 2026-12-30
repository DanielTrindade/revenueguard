import { AlertBadge } from '@/components/alert-badge';
import { CorrectionAction } from '@/components/correction-action';
import { CorrectionHistory } from '@/components/correction-history';
import { Evidence } from '@/components/evidence';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ExceptionCase } from '@/lib/cases';
import { attemptKey, type Proposal } from '@/lib/corrections';
import { formatDateTime, formatElapsed, formatMoney } from '@/lib/format';
import {
  BLOCK_LABEL,
  caseReason,
  inconclusiveLabel,
  methodLabel,
  orderStatusLabel,
  PRIORITY_LABEL,
  paymentStatusLabel,
} from '@/lib/labels';

function proposalText(item: ExceptionCase, proposal: Proposal) {
  if (proposal.kind === 'blocked') {
    return { title: 'Sem ação disponível', explanation: BLOCK_LABEL[proposal.reason] };
  }
  if (proposal.kind === 'consult') {
    return {
      title: 'Tentativa sem resultado confirmado',
      explanation:
        'Consulte de novo com a mesma chave. Nenhuma nova escrita é oferecida até haver resultado.',
    };
  }
  return {
    title: 'Ação proposta',
    explanation: `Dar baixa no pedido ${item.orderId} na loja simulada, com o pagamento ${item.paymentId}.`,
  };
}

export function CaseCard({
  item,
  position,
  now,
  staleReason,
  proposal,
  newerRead,
}: {
  item: ExceptionCase;
  position: number;
  now: Date;
  /** Preenchido quando a última verificação não conseguiu reavaliar o caso. */
  staleReason: string | undefined;
  proposal: Proposal;
  /** Leitura do pedido feita por uma tentativa depois da coleta que gerou a evidência. */
  newerRead: { status: string; at: string } | undefined;
}) {
  const { payment, order } = item.evidence;
  const amount = (label: string, cents: number | undefined) =>
    cents === undefined ? [] : [{ label, value: formatMoney(cents, item.currency) }];
  // No caso de reembolso, a data é a da última atualização do pagamento, não a da aprovação.
  const dateLabel =
    item.rule === 'refund_not_reflected' ? 'Última atualização' : 'Aprovação ou atualização';
  return (
    <Card className="wrap-anywhere">
      {/* Flexível para valor ou ID longo descerem de linha em vez de espremer o título. */}
      <CardHeader className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-40 flex-1">
          <CardTitle>
            <h3>
              {position}. Pedido {item.orderId}
            </h3>
          </CardTitle>
          <CardDescription>Pagamento {item.paymentId}</CardDescription>
        </div>
        <div className="ml-auto flex max-w-full flex-col items-end gap-1">
          <span className="font-semibold text-lg tabular-nums">
            {formatMoney(item.exposedCents, item.currency)}
          </span>
          {item.status === 'investigating' && <Badge variant="outline">Em investigação</Badge>}
          {item.priority === 'critical' ? (
            <AlertBadge>{PRIORITY_LABEL.critical}</AlertBadge>
          ) : (
            <Badge variant="secondary">{PRIORITY_LABEL.high}</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {staleReason && (
          <div className="flex flex-col items-start gap-1 rounded-lg border border-destructive p-3">
            <AlertBadge>Evidência desatualizada</AlertBadge>
            <p>
              A última verificação não conseguiu reavaliar este caso:{' '}
              {inconclusiveLabel(staleReason)}
            </p>
            <p>O motivo e os status abaixo são anteriores a ela e podem não valer mais.</p>
          </div>
        )}
        {newerRead && (
          <p className="rounded-lg border p-3">
            Uma tentativa de {formatDateTime(newerRead.at)} leu o pedido como{' '}
            {orderStatusLabel(newerRead.status)}. O motivo e os status da coleta são anteriores a
            ela.
          </p>
        )}
        <p>
          {staleReason && 'Na avaliação anterior: '}
          {!staleReason && newerRead && 'Na última coleta: '}
          {caseReason(item)}
        </p>
        <p className="text-muted-foreground">
          {item.rule === 'refund_not_reflected' ? 'Última' : 'Aprovação ou última'} atualização do
          pagamento {formatElapsed(item.occurredAt, now)}.
        </p>
        {/* Sempre montado, para o resultado do envio não sumir quando a tela é redesenhada. */}
        <CorrectionAction
          caseId={item.id}
          attemptKey={attemptKey(item.id, item.corrections)}
          orderId={item.orderId}
          amount={formatMoney(item.exposedCents, item.currency)}
          cancelled={order.status === 'cancelled'}
          consult={proposal.kind === 'consult' ? proposal.attempt : undefined}
          canOffer={proposal.kind === 'offer'}
          {...proposalText(item, proposal)}
        />
        <CorrectionHistory item={item} />
        <h4 className="font-medium">Evidências</h4>
        <Evidence
          source={`Pagamento (Mercado Pago)${newerRead ? ', na última coleta' : ''}`}
          fields={[
            { label: 'ID externo', value: payment.id },
            ...amount('Valor reembolsado', payment.refundedCents),
            { label: 'Status', value: paymentStatusLabel(payment.status) },
            { label: 'Método', value: methodLabel(payment.method) },
            { label: dateLabel, value: formatDateTime(item.occurredAt) },
            ...(item.evidence.otherPaid ?? []).flatMap(({ id, cents }) =>
              amount(`Saldo pago na cobrança ${id}`, cents),
            ),
          ]}
        />
        <Evidence
          source={`Pedido (WooCommerce)${newerRead ? ', na última coleta' : ''}`}
          fields={[
            { label: 'ID externo', value: order.id },
            ...amount('Reembolso registrado', order.refundedCents),
            { label: 'Status', value: orderStatusLabel(order.status) },
            { label: 'Atualizado em', value: formatDateTime(order.updatedAt) },
          ]}
        />
      </CardContent>
    </Card>
  );
}
