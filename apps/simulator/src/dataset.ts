/**
 * DADOS SIMULADOS. Nenhum pedido, pagamento ou valor daqui é real.
 * Reproduz o exemplo do brief: 100 pedidos, 85 com pagamento confirmado,
 * 82 com baixa e 3 divergentes que somam R$ 1.200,00.
 */

export type WooOrder = {
  id: number;
  number: string;
  status: string;
  currency: string;
  total: string;
  date_created_gmt: string;
  date_modified_gmt: string;
  date_paid_gmt: string | null;
  payment_method: string;
  transaction_id: string;
};

export type MercadoPagoPayment = {
  id: number;
  status: string;
  status_detail: string;
  external_reference: string | null;
  currency_id: string;
  transaction_amount: number;
  transaction_amount_refunded: number;
  payment_method_id: string;
  payment_type_id: string;
  date_created: string;
  date_approved: string | null;
  date_last_updated: string;
};

export type Dataset = {
  orders: WooOrder[];
  payments: MercadoPagoPayment[];
  /** Gabarito: IDs dos pagamentos que a regra "pago sem baixa" deve apontar. */
  expected: { paymentId: number; orderId: number; amountCents: number }[];
};

type Scenario =
  | 'settled'
  | 'paid_pending'
  | 'paid_cancelled'
  | 'unpaid_pending'
  | 'unpaid_cancelled'
  | 'rejected'
  | 'refunded';

const MINUTE = 60_000;

const DIVERGENT: Record<number, { scenario: Scenario; amountCents: number }> = {
  17: { scenario: 'paid_pending', amountCents: 38_990 },
  46: { scenario: 'paid_cancelled', amountCents: 54_900 },
  73: { scenario: 'paid_pending', amountCents: 26_110 },
};

function scenarioFor(index: number): Scenario {
  const divergent = DIVERGENT[index];
  if (divergent) return divergent.scenario;
  if (index < 85) return 'settled';
  if (index < 91) return 'unpaid_pending';
  if (index < 96) return 'unpaid_cancelled';
  if (index < 99) return 'rejected';
  return 'refunded';
}

const wooDate = (ms: number) => new Date(ms).toISOString().slice(0, 19);
const mpDate = (ms: number) => new Date(ms).toISOString();

export function createDataset(now: Date = new Date()): Dataset {
  const dataset: Dataset = { orders: [], payments: [], expected: [] };
  const start = now.getTime() - 24 * 60 * MINUTE;

  for (let index = 0; index < 100; index++) {
    const scenario = scenarioFor(index);
    const orderId = 1001 + index;
    const paymentId = 900_001 + index;
    const amountCents = DIVERGENT[index]?.amountCents ?? 4_990 + ((index * 7_919) % 45_000);
    const amount = amountCents / 100;
    // A cada 14 minutos: o último pedido fica a quase uma hora de `now`.
    const createdAt = start + index * 14 * MINUTE;
    const paidAt = createdAt + 3 * MINUTE;
    const boleto = index % 5 === 0;

    const paid = ['settled', 'paid_pending', 'paid_cancelled', 'refunded'].includes(scenario);
    const settled = scenario === 'settled' || scenario === 'refunded';
    const orderStatus = {
      settled: index % 3 === 0 ? 'completed' : 'processing',
      paid_pending: 'pending',
      paid_cancelled: 'cancelled',
      unpaid_pending: 'pending',
      unpaid_cancelled: 'cancelled',
      rejected: 'failed',
      refunded: 'refunded',
    }[scenario];
    const [status, detail] = {
      settled: ['approved', 'accredited'],
      paid_pending: ['approved', 'accredited'],
      paid_cancelled: ['approved', 'accredited'],
      unpaid_pending: ['pending', 'pending_waiting_transfer'],
      unpaid_cancelled: ['cancelled', 'expired'],
      rejected: ['rejected', 'bank_rejected'],
      refunded: ['refunded', 'refunded'],
    }[scenario] as [string, string];
    const modifiedAt = settled
      ? paidAt + MINUTE
      : orderStatus === 'cancelled'
        ? createdAt + 30 * MINUTE
        : createdAt;

    dataset.orders.push({
      id: orderId,
      number: String(orderId),
      status: orderStatus,
      currency: 'BRL',
      total: amount.toFixed(2),
      date_created_gmt: wooDate(createdAt),
      date_modified_gmt: wooDate(modifiedAt),
      date_paid_gmt: settled ? wooDate(paidAt + MINUTE) : null,
      payment_method: boleto ? 'woo-mercado-pago-ticket' : 'woo-mercado-pago-pix',
      transaction_id: settled ? String(paymentId) : '',
    });
    dataset.payments.push({
      id: paymentId,
      status,
      status_detail: detail,
      external_reference: `WC-${orderId}`,
      currency_id: 'BRL',
      transaction_amount: amount,
      transaction_amount_refunded: scenario === 'refunded' ? amount : 0,
      payment_method_id: boleto ? 'bolbradesco' : 'pix',
      payment_type_id: boleto ? 'ticket' : 'bank_transfer',
      date_created: mpDate(createdAt),
      date_approved: paid ? mpDate(paidAt) : null,
      date_last_updated: mpDate(paid ? paidAt : createdAt),
    });
    if (DIVERGENT[index]) dataset.expected.push({ paymentId, orderId, amountCents });
  }

  // Caso ambíguo: pagamento aprovado sem referência a pedido (ex.: link de pagamento avulso).
  const avulso = now.getTime() - 5 * 60 * MINUTE;
  dataset.payments.push({
    id: 900_500,
    status: 'approved',
    status_detail: 'accredited',
    external_reference: null,
    currency_id: 'BRL',
    transaction_amount: 150,
    transaction_amount_refunded: 0,
    payment_method_id: 'pix',
    payment_type_id: 'bank_transfer',
    date_created: mpDate(avulso),
    date_approved: mpDate(avulso),
    date_last_updated: mpDate(avulso),
  });
  return dataset;
}
