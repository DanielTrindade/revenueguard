import { expect, test } from 'vitest';
import type { ExceptionCase } from '../src/lib/cases';
import { caseReason, inconclusiveLabel, methodLabel } from '../src/lib/labels';
import { exceptionCase } from './fixtures';

const withOrderStatus = (status: string): ExceptionCase => {
  const base = exceptionCase();
  return { ...base, evidence: { ...base.evidence, order: { ...base.evidence.order, status } } };
};

test('o motivo vem da regra e do status do pedido', () => {
  expect(caseReason(withOrderStatus('cancelled'))).toContain('foi cancelado na loja');
  expect(caseReason(withOrderStatus('pending'))).toContain('sem baixa na loja (status: pendente)');
  expect(caseReason(withOrderStatus('on-hold'))).toContain('status: aguardando');
  expect(caseReason({ ...exceptionCase(), rule: 'outra' })).toBe(
    'Divergência apontada pela regra outra.',
  );
});

test('o motivo do reembolso distingue registro ausente de registro parcial', () => {
  const refund = (refundedCents: number): ExceptionCase => {
    const base = withOrderStatus('processing');
    const order = { ...base.evidence.order, refundedCents };
    return { ...base, rule: 'refund_not_reflected', evidence: { ...base.evidence, order } };
  };
  expect(caseReason(refund(0))).toContain('não registra reembolso no pedido (status: processando)');
  expect(caseReason(refund(100))).toContain('só parte dele');
});

test.each([
  'no_order_reference',
  'order_not_found',
  'amount_mismatch',
  'order_status_unknown',
  'refund_status_unclear',
  'refund_other_charge',
  'order_refunds_unknown',
  'other_charge_paid',
  'multiple_refunds',
])('o motivo inconclusivo %s tem texto em português', (reason) => {
  expect(inconclusiveLabel(reason)).not.toBe(reason);
});

test('valor desconhecido aparece como veio da fonte', () => {
  expect(inconclusiveLabel('novo_motivo')).toBe('novo_motivo');
  expect(methodLabel('toString')).toBe('toString');
});
