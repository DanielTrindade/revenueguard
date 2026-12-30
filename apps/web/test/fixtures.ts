// DADOS SIMULADOS usados só nos testes.
import type { Attempt, CasesResponse, ExceptionCase } from '../src/lib/cases';

export const exceptionCase = (): ExceptionCase => ({
  id: 1,
  rule: 'paid_without_settlement',
  status: 'open',
  priority: 'high',
  paymentId: '900018',
  orderId: '1018',
  exposedCents: 38_990,
  currency: 'BRL',
  refundedCents: 0,
  orderTransactionId: '',
  evidence: {
    payment: { id: '900018', status: 'approved', method: 'pix' },
    order: { id: '1018', status: 'pending', updatedAt: '2026-12-29T11:00:00.000Z' },
  },
  occurredAt: '2026-12-29T11:03:00.000Z',
  resolvedAt: null,
  resolution: null,
  reconciledCents: null,
  corrections: [],
});

export const attempt = (overrides: Partial<Attempt> = {}): Attempt => ({
  id: 7,
  idempotencyKey: 'painel-1-0',
  approvedBy: 'Ana',
  status: 'applied',
  reason: null,
  requestedAt: '2026-12-29T12:00:30.000Z',
  finishedAt: '2026-12-29T12:00:31.000Z',
  orderStatusBefore: 'pending',
  orderStatusAfter: 'processing',
  ...overrides,
});

export const response = (overrides: Partial<CasesResponse> = {}): CasesResponse => ({
  cases: [exceptionCase()],
  underInvestigation: [{ currency: 'BRL', cents: 38_990 }],
  reconciled: [],
  lastRun: { finishedAt: '2026-12-29T12:00:00.000Z', inconclusive: [] },
  ...overrides,
});
