import { AlertBadge } from '@/components/alert-badge';
import { CorrectionAction } from '@/components/correction-action';
import { CorrectionHistory } from '@/components/correction-history';
import { Evidence } from '@/components/evidence';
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

export function CaseCard({
  item,
  position,
  now,
  staleReason,
  proposal,
}: {
  item: ExceptionCase;
  position: number;
  now: Date;
  /** Preenchido quando a última verificação não conseguiu reavaliar o caso. */
  staleReason: string | undefined;
  proposal: Proposal;
}) {
  const { payment, order } = item.evidence;
  return (
    <Card className="wrap-anywhere">
      {/* A linha flexível é a segunda: os selos não afastam o pagamento do título. */}
      <CardHeader className="has-data-[slot=card-description]:grid-rows-[auto_1fr]">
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
          {item.priority === 'critical' ? (
            <AlertBadge>{PRIORITY_LABEL.critical}</AlertBadge>
          ) : (
            <Badge variant="secondary">{PRIORITY_LABEL.high}</Badge>
          )}
        </CardAction>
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
        <p>
          {staleReason && 'Na avaliação anterior: '}
          {caseReason(item)}
        </p>
        <p className="text-muted-foreground">
          Aprovação ou última atualização do pagamento {formatElapsed(item.occurredAt, now)}.
        </p>
        <section className="flex flex-col items-start gap-2 rounded-lg border p-3">
          <h4 className="font-medium">
            {proposal.kind === 'consult' ? 'Tentativa sem resultado confirmado' : 'Ação proposta'}
          </h4>
          {proposal.kind === 'blocked' ? (
            <p>{BLOCK_LABEL[proposal.reason]}</p>
          ) : (
            <p>
              {proposal.kind === 'consult'
                ? 'Consulte de novo com a mesma chave. Nenhuma nova escrita é oferecida até haver resultado.'
                : `Dar baixa no pedido ${item.orderId} na loja simulada, com o pagamento ${item.paymentId}.`}
            </p>
          )}
          {/* Sempre montado, para o resultado do envio não sumir quando a tela é redesenhada. */}
          <CorrectionAction
            caseId={item.id}
            attemptKey={attemptKey(item.id, item.corrections)}
            orderId={item.orderId}
            amount={formatMoney(item.exposedCents, item.currency)}
            cancelled={order.status === 'cancelled'}
            consult={proposal.kind === 'consult' ? proposal.attempt : undefined}
            blocked={proposal.kind === 'blocked'}
          />
        </section>
        <CorrectionHistory item={item} />
        <h4 className="font-medium">Evidências</h4>
        <Evidence
          source="Pagamento (Mercado Pago)"
          fields={[
            { label: 'ID externo', value: payment.id },
            { label: 'Status', value: paymentStatusLabel(payment.status) },
            { label: 'Método', value: methodLabel(payment.method) },
            { label: 'Aprovação ou atualização', value: formatDateTime(item.occurredAt) },
          ]}
        />
        <Evidence
          source="Pedido (WooCommerce)"
          fields={[
            { label: 'ID externo', value: order.id },
            { label: 'Status', value: orderStatusLabel(order.status) },
            { label: 'Atualizado em', value: formatDateTime(order.updatedAt) },
          ]}
        />
      </CardContent>
    </Card>
  );
}
