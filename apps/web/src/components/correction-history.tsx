import { Evidence } from '@/components/evidence';
import type { ExceptionCase } from '@/lib/cases';
import { attemptState } from '@/lib/corrections';
import { formatDateTime } from '@/lib/format';
import { ATTEMPT_STATE_LABEL, orderStatusLabel, reasonLabel } from '@/lib/labels';

const status = (value: string | null) => (value ? orderStatusLabel(value) : 'sem leitura');

/** Histórico da correção de um caso, da tentativa mais recente para a mais antiga. */
export function CorrectionHistory({ item }: { item: ExceptionCase }) {
  if (item.corrections.length === 0) return null;
  return (
    <>
      <h4 className="font-medium">Histórico da correção</h4>
      <ol reversed className="flex flex-col gap-3">
        {item.corrections.toReversed().map((attempt) => (
          <li key={attempt.id}>
            <Evidence
              source={ATTEMPT_STATE_LABEL[attemptState(attempt, item)]}
              fields={[
                { label: 'Quem aprovou', value: attempt.approvedBy },
                { label: 'Quando', value: formatDateTime(attempt.requestedAt) },
                { label: 'Pedido antes', value: status(attempt.orderStatusBefore) },
                { label: 'Pedido depois', value: status(attempt.orderStatusAfter) },
                ...(attempt.reason
                  ? [{ label: 'Motivo', value: reasonLabel(attempt.reason) }]
                  : []),
              ]}
            />
          </li>
        ))}
      </ol>
    </>
  );
}
