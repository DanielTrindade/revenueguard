// DADOS SIMULADOS usados só nos testes.
import type { CasesResponse, ExceptionCase } from '../src/lib/cases';

export const exceptionCase = (): ExceptionCase => ({
  id: 1,
  rule: 'paid_without_settlement',
  status: 'open',
  priority: 'high',
  paymentId: '900018',
  orderId: '1018',
  exposedCents: 38_990,
  currency: 'BRL',
  evidence: {
    payment: { id: '900018', status: 'approved', method: 'pix' },
    order: { id: '1018', status: 'pending', updatedAt: '2026-12-29T11:00:00.000Z' },
  },
  occurredAt: '2026-12-29T11:03:00.000Z',
});

export const response = (overrides: Partial<CasesResponse> = {}): CasesResponse => ({
  cases: [exceptionCase()],
  underInvestigation: [{ currency: 'BRL', cents: 38_990 }],
  lastRun: { finishedAt: '2026-12-29T12:00:00.000Z', inconclusive: [] },
  ...overrides,
});
