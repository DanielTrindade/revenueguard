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
  /** Reembolsos registrados no pedido; como no WooCommerce, o total vem negativo. */
  refunds: { id: number; reason: string; total: string }[];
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

type MetaAction = { action_type: string; value: string; '7d_click'?: string; '1d_view'?: string };

export type MetaInsight = {
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  spend: string;
  actions?: MetaAction[];
  action_values?: MetaAction[];
  date_start: string;
  date_stop: string;
};

export type MetaAds = {
  account: { id: string; currency: string; timezone_name: string };
  insights: MetaInsight[];
};

/** Dinheiro em centavos inteiros; o simulador converte para micros só ao responder. */
export type GoogleAdsRow = {
  campaignId: string;
  campaignName: string;
  day: string;
  costCents: number;
  /** Compras atribuídas; a API admite frações. */
  conversions: number;
  conversionValueCents: number;
};

export type GoogleAds = {
  account: { customerId: string; currencyCode: string; timeZone: string };
  rows: GoogleAdsRow[];
};

export type Dataset = {
  google: GoogleAds;
  meta: MetaAds;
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
  const dataset: Dataset = {
    google: createGoogleAds(now),
    meta: createMetaAds(now),
    orders: [],
    payments: [],
    expected: [],
  };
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
      refunds:
        scenario === 'refunded'
          ? [{ id: 5_000 + index, reason: '', total: `-${decimal(amountCents)}` }]
          : [],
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

/** Centavos inteiros no formato decimal das APIs (`2005` → `"20.05"`), sem ponto flutuante. */
export function decimal(cents: number): string {
  const rest = cents % 100;
  return `${(cents - rest) / 100}.${String(rest).padStart(2, '0')}`;
}

/**
 * SIMULADO: 3 campanhas fictícias nos últimos 14 dias. Os totais não derivam dos pedidos acima
 * e não provam nada sobre eles.
 */
function createMetaAds(now: Date): MetaAds {
  const timezone = 'America/Sao_Paulo';
  const account = { id: '999000111', currency: 'BRL', timezone_name: timezone };
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const campaigns = ['Remarketing', 'Prospecção', 'Alcance'];
  const insights: MetaInsight[] = [];
  for (let ago = 13; ago >= 0; ago--) {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) - ago * 24 * 60 * MINUTE)
      .toISOString()
      .slice(0, 10);
    for (const [index, name] of campaigns.entries()) {
      const insight: MetaInsight = {
        account_id: account.id,
        campaign_id: String(880_001 + index),
        campaign_name: `[SIMULADO] ${name}`,
        spend: decimal(2_000 + index * 1_500 + ago * 37),
        date_start: day,
        date_stop: day,
      };
      // Como na Meta, campanha sem compra atribuída não traz a ação.
      if (name !== 'Alcance') {
        const count = 1 + ((ago + index) % 3);
        // Tipos que se sobrepõem, como na API real. Cada tipo e cada coluna tem um número
        // diferente, para que ler o campo errado apareça nos testes.
        const purchases = (format: (units: number) => string): MetaAction[] =>
          [
            ['purchase', 10],
            ['offsite_conversion.fb_pixel_purchase', 0],
            ['omni_purchase', 20],
          ].map(([type, extra]) => {
            const column = (n: number) => format(n + Number(extra));
            return {
              action_type: String(type),
              value: column(count + 5),
              '7d_click': column(count),
              '1d_view': column(count + 2),
            };
          });
        insight.actions = purchases(String);
        // Cada compra simulada vale R$ 89,90.
        insight.action_values = purchases((units) => decimal(units * 8_990));
      }
      insights.push(insight);
    }
  }
  return { account, insights };
}

/**
 * SIMULADO: 3 campanhas fictícias em 90 dias, a maior janela de conversão, sem relação com os
 * pedidos acima.
 */
function createGoogleAds(now: Date): GoogleAds {
  const timeZone = 'America/Sao_Paulo';
  const account = { customerId: '1112223333', currencyCode: 'BRL', timeZone };
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const campaigns = ['Pesquisa da marca', 'Shopping', 'Display'];
  const rows: GoogleAdsRow[] = [];
  for (let ago = 89; ago >= 0; ago--) {
    const day = new Date(Date.parse(`${today}T00:00:00Z`) - ago * 24 * 60 * MINUTE)
      .toISOString()
      .slice(0, 10);
    for (const [index, name] of campaigns.entries()) {
      const conversions = name === 'Display' ? 0 : 1 + ((ago + index) % 3) / 2;
      rows.push({
        campaignId: String(770_001 + index),
        campaignName: `[SIMULADO] ${name}`,
        day,
        costCents: 1_800 + index * 1_200 + ago * 41,
        conversions,
        conversionValueCents: Math.round(conversions * 7_990),
      });
    }
  }
  return { account, rows };
}
