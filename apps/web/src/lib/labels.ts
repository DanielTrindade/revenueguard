import type { ExceptionCase } from './cases';
import type { AttemptState, Attribution, BlockReason, Proposal } from './corrections';

// Valores desconhecidos aparecem como vieram da fonte, em vez de ganharem um texto inventado.
const label = (labels: Record<string, string>, value: string) =>
  Object.hasOwn(labels, value) ? (labels[value] as string) : value;

const ORDER_STATUS: Record<string, string> = {
  pending: 'pendente',
  'on-hold': 'aguardando',
  failed: 'falhou',
  cancelled: 'cancelado',
  processing: 'processando',
  completed: 'concluído',
};

const PAYMENT_STATUS: Record<string, string> = { approved: 'aprovado' };

const METHOD: Record<string, string> = { pix: 'Pix', bolbradesco: 'Boleto (Bradesco)' };

const INCONCLUSIVE: Record<string, string> = {
  no_order_reference: 'O pagamento não tem referência a um pedido da loja.',
  order_not_found: 'O pedido referenciado pelo pagamento não foi encontrado.',
  amount_mismatch: 'O valor ou a moeda do pagamento não confere com o pedido.',
  order_status_unknown: 'O pedido está em um status que a regra não reconhece.',
};

export const orderStatusLabel = (status: string) => label(ORDER_STATUS, status);
export const paymentStatusLabel = (status: string) => label(PAYMENT_STATUS, status);
export const methodLabel = (method: string) => label(METHOD, method);
export const inconclusiveLabel = (reason: string) => label(INCONCLUSIVE, reason);

export const PRIORITY_FILTER_LABEL: Record<ExceptionCase['priority'], string> = {
  critical: 'Crítica',
  high: 'Alta',
};

export const PRIORITY_LABEL: Record<ExceptionCase['priority'], string> = {
  critical: 'Prioridade crítica',
  high: 'Prioridade alta',
};

const RULE: Record<string, string> = { paid_without_settlement: 'Pagamento sem baixa' };

export const ruleLabel = (rule: string) => label(RULE, rule);

export function caseReason({ rule, evidence }: ExceptionCase): string {
  if (rule !== 'paid_without_settlement') return `Divergência apontada pela regra ${rule}.`;
  if (evidence.order.status === 'cancelled') {
    return 'Pagamento aprovado no Mercado Pago, mas o pedido foi cancelado na loja.';
  }
  const status = orderStatusLabel(evidence.order.status);
  return `Pagamento aprovado no Mercado Pago, mas o pedido segue sem baixa na loja (status: ${status}).`;
}

export const ATTEMPT_STATE_LABEL: Record<AttemptState, string> = {
  in_progress: 'Em andamento',
  applied_waiting: 'Aplicada, aguardando a coleta',
  confirmed: 'Confirmada pela coleta',
  applied_unconfirmed: 'Aplicada, sem confirmação da coleta',
  already_settled: 'Pedido já tinha baixa',
  refused: 'Recusada',
  failed: 'Falhou',
  uncertain: 'Resultado incerto',
};

/** Todos os motivos que a API grava em uma tentativa. */
export const CORRECTION_REASON: Record<string, string> = {
  already_corrected: 'Este caso já recebeu uma correção aplicada.',
  amount_mismatch: 'O valor ou a moeda não confere mais com o caso.',
  case_not_found: 'O caso não existe.',
  case_not_open: 'O caso não está mais aberto nem em investigação.',
  cancelled_after_settlement:
    'O pedido já tinha recebido a baixa deste pagamento e foi cancelado depois.',
  cancelled_with_transaction:
    'O pedido está cancelado e registra a transação de outra cobrança; não é seguro reativá-lo.',
  confirmed_by_read: 'A baixa foi confirmada relendo o pedido.',
  correction_in_progress: 'Havia outra solicitação em andamento para este pedido.',
  corrections_disabled: 'As correções estão desligadas no servidor.',
  idempotency_key_reused: 'A chave desta tentativa já foi usada em outro caso.',
  interrupted_before_write: 'A tentativa foi interrompida antes de escrever na loja.',
  not_applied: 'A escrita não teve efeito na loja.',
  order_status_unknown: 'O pedido está em um status que a regra não reconhece.',
  payment_not_approved: 'O pagamento não está mais aprovado.',
  payment_order_mismatch: 'O pagamento não corresponde mais a este pedido.',
  payment_refunded: 'O pagamento tem reembolso.',
  previous_outcome_unknown: 'Outra tentativa neste pedido ainda não teve o resultado confirmado.',
  settled_by_other_transaction: 'A baixa do pedido veio de outra transação.',
  source_unavailable: 'A loja ou o Mercado Pago não respondeu; nada foi escrito.',
  target_not_simulator: 'A loja configurada não se identificou como o simulador local.',
  write_rejected: 'A loja rejeitou a escrita.',
  write_unconfirmed: 'A escrita saiu, mas a baixa não foi confirmada.',
};

export const reasonLabel = (reason: string) => label(CORRECTION_REASON, reason);

export const BLOCK_LABEL: Record<BlockReason, string> = {
  unknown_rule: 'Não há correção prevista para esta regra.',
  applied_waiting:
    'A correção já foi aplicada. O caso sai da fila quando a coleta confirmar a baixa.',
  settled_waiting:
    'O pedido já tinha baixa e nada foi escrito por esta tentativa. Aguarde a próxima coleta.',
  stale_evidence:
    'A evidência está desatualizada: a última verificação não conseguiu reavaliar este caso.',
  partial_refund:
    'O pagamento tem reembolso parcial, e a baixa pelo valor do pedido não se aplica.',
  cancelled_with_transaction:
    'O pedido foi cancelado e a loja registra nele outra cobrança. Não há baixa a propor; confira se cabe reembolso deste pagamento.',
  order_has_unfinished:
    'Outro caso deste pedido tem uma tentativa sem resultado confirmado. Consulte-a primeiro.',
};

/** O próximo passo quando o painel não oferece a correção. */
const BLOCK_ACTION: Record<BlockReason, string> = {
  unknown_rule: 'investigar manualmente',
  applied_waiting: 'aguardar a coleta',
  settled_waiting: 'aguardar a coleta',
  stale_evidence: 'conferir o pedido e o pagamento na origem',
  partial_refund: 'conferir o reembolso',
  cancelled_with_transaction: 'conferir se cabe reembolso',
  order_has_unfinished: 'consultar a outra tentativa do pedido',
};

export const CONSULT_TITLE = 'Ação proposta: consultar a tentativa em aberto';

/** Título e explicação da ação proposta, presentes em todo caso pendente. */
export function proposalText(item: ExceptionCase, proposal: Proposal) {
  if (proposal.kind === 'blocked') {
    return {
      title: `Ação proposta: ${BLOCK_ACTION[proposal.reason]}`,
      explanation: BLOCK_LABEL[proposal.reason],
    };
  }
  if (proposal.kind === 'consult') {
    return {
      title: CONSULT_TITLE,
      explanation:
        'A tentativa está sem resultado confirmado. Consulte de novo com a mesma chave; nenhuma nova escrita é oferecida até haver resultado.',
    };
  }
  return {
    title: 'Ação proposta: dar baixa no pedido',
    explanation: `Dar baixa no pedido ${item.orderId} na loja simulada, com o pagamento ${item.paymentId}.`,
  };
}

export const ATTRIBUTION: Record<Attribution, { label: string; description: string }> = {
  reconciled: {
    label: 'Reconciliado',
    description: 'A coleta confirmou a baixa feita pela correção aprovada.',
  },
  unconfirmed: {
    label: 'Sem confirmação',
    description:
      'A correção foi aplicada, mas a coleta não confirma a baixa dela: a transação do pedido ainda não foi coletada ou é outra, a cobrança tem caso ativo, o pedido não está mais com baixa ou o pagamento deixou de estar aprovado. Não conta como reconciliado.',
  },
  settled_otherwise: {
    label: 'Resolvido por outro caminho',
    description:
      'O pedido teve baixa sem uma correção aplicada registrada; não conta como reconciliado.',
  },
  cancelled_after_settlement: {
    label: 'Cancelado após a baixa',
    description:
      'O pedido recebeu a baixa deste pagamento e foi cancelado depois; não conta como reconciliado. Confira se cabe reembolso.',
  },
  payment_not_effective: {
    label: 'Encerrado sem baixa',
    description: 'O pagamento deixou de valer; não conta como reconciliado.',
  },
};
