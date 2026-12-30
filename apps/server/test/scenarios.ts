/**
 * DADOS SIMULADOS. Cenários rotulados da regra "pago sem baixa"; nenhum pedido, pagamento ou valor
 * daqui é real. Descritos em `docs/cenarios.md`.
 *
 * O rótulo diz o que aconteceu no negócio, não o que a regra responde: assim a medição pode
 * mostrar erros. A unidade medida é a cobrança, porque a regra abre um caso por pagamento.
 */
import type { Dataset } from '@revenueguard/simulator';

type SimOrder = Dataset['orders'][number];
type SimPayment = Dataset['payments'][number];

/**
 * - `divergent`: houve dinheiro confirmado sem baixa além da tolerância; deve haver alerta.
 * - `clean`: não houve; um alerta seria falso.
 * - `ambiguous`: os dados coletados não permitem afirmar; fica fora de precisão e cobertura.
 */
export type Label = 'divergent' | 'clean' | 'ambiguous';

/** Situação da cobrança depois da última rodada. */
export type Outcome =
  | { case: 'open'; priority: 'critical' | 'high'; cents: number }
  | { case: 'resolved'; resolution: 'order_settled' | 'payment_not_effective' }
  | { case: 'none' }
  | { case: 'none'; waiting: true }
  | {
      case: 'none';
      inconclusive:
        | 'no_order_reference'
        | 'order_not_found'
        | 'amount_mismatch'
        | 'order_status_unknown';
    };

/** O que a loja e o PSP passam a responder a partir de uma rodada. */
type Snapshot = { orders?: SimOrder[]; payments?: SimPayment[] };

export type Scenario = {
  name: string;
  /** Uma entrada por rodada de coleta; `{}` quando nada muda. */
  rounds: Snapshot[];
  charges: { paymentId: number; label: Label; expected: Outcome }[];
};

export const NOW = new Date('2026-12-29T12:00:00Z');
/** Horário de cada coleta, em minutos a partir de `NOW`. */
export const ROUND_MINUTES = [0, 10, 20];

const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

function order(id: number, status: string, cents: number, updated = -60): SimOrder {
  return {
    id,
    number: String(id),
    status,
    currency: 'BRL',
    total: (cents / 100).toFixed(2),
    date_created_gmt: at(-90).slice(0, 19),
    date_modified_gmt: at(updated).slice(0, 19),
    date_paid_gmt: null,
    payment_method: METHODS.pix.gateway,
    transaction_id: '',
    refunds: [],
  };
}

/** Pedido que recebeu a baixa: guarda a data e a transação, mesmo se cancelado depois. */
function paidOrder(
  id: number,
  status: string,
  cents: number,
  paymentId: number,
  updated = -59,
): SimOrder {
  return {
    ...order(id, status, cents, updated),
    date_paid_gmt: at(-59).slice(0, 19),
    transaction_id: String(paymentId),
  };
}

/** Gateway do pedido e meio do pagamento. Os cenários que não informam um usam Pix. */
const METHODS = {
  pix: { gateway: 'woo-mercado-pago-pix', id: 'pix', type: 'bank_transfer' },
  boleto: { gateway: 'woo-mercado-pago-ticket', id: 'bolbradesco', type: 'ticket' },
  card: { gateway: 'woo-mercado-pago-custom', id: 'visa', type: 'credit_card' },
};

const paidWith = (method: keyof typeof METHODS, target: SimOrder): SimOrder => ({
  ...target,
  payment_method: METHODS[method].gateway,
});

type PaymentOptions = {
  method?: keyof typeof METHODS;
  status?: string;
  refundedCents?: number;
  /** Minuto da aprovação; vale só para quem chegou a ser aprovado. */
  approved?: number;
  updated?: number;
  reference?: string | null;
};

function payment(
  id: number,
  orderId: number,
  cents: number,
  options: PaymentOptions = {},
): SimPayment {
  const { status = 'approved', refundedCents = 0, approved = -60, method = 'pix' } = options;
  const wasApproved = ['approved', 'refunded', 'charged_back'].includes(status);
  const reference = options.reference === undefined ? `WC-${orderId}` : options.reference;
  return {
    id,
    status,
    status_detail: status,
    external_reference: reference,
    currency_id: 'BRL',
    transaction_amount: cents / 100,
    transaction_amount_refunded: refundedCents / 100,
    payment_method_id: METHODS[method].id,
    payment_type_id: METHODS[method].type,
    date_created: at(-75),
    date_approved: wasApproved ? at(approved) : null,
    date_last_updated: at(options.updated ?? approved),
  };
}

const open = (cents: number, priority: 'critical' | 'high' = 'high'): Outcome => ({
  case: 'open',
  priority,
  cents,
});
const settled: Outcome = { case: 'resolved', resolution: 'order_settled' };
const none: Outcome = { case: 'none' };

/** Um pedido e um pagamento que não mudam entre as rodadas. */
function single(
  name: string,
  label: Label,
  expected: Outcome,
  target: SimOrder | null,
  paid: SimPayment,
): Scenario {
  return {
    name,
    rounds: [{ orders: target ? [target] : [], payments: [paid] }, {}, {}],
    charges: [{ paymentId: paid.id, label, expected }],
  };
}

export const SCENARIOS: Scenario[] = [
  // Divergências
  single(
    'pago e pedido pendente',
    'divergent',
    open(10_000),
    order(2001, 'pending', 10_000),
    payment(800_001, 2001, 10_000),
  ),
  single(
    'pago e pedido em espera',
    'divergent',
    open(11_000),
    order(2002, 'on-hold', 11_000),
    payment(800_002, 2002, 11_000),
  ),
  single(
    'pago e pedido já cancelado',
    'divergent',
    open(12_000, 'critical'),
    order(2003, 'cancelled', 12_000),
    payment(800_003, 2003, 12_000),
  ),
  single(
    'reembolso parcial de pedido sem baixa',
    'divergent',
    open(9_000),
    order(2004, 'pending', 13_000),
    payment(800_004, 2004, 13_000, { refundedCents: 4_000 }),
  ),
  {
    name: 'loja cancela o pedido pago depois do alerta',
    rounds: [
      { orders: [order(2005, 'pending', 14_000)], payments: [payment(800_005, 2005, 14_000)] },
      { orders: [order(2005, 'cancelled', 14_000, 9)] },
      {},
    ],
    charges: [{ paymentId: 800_005, label: 'divergent', expected: open(14_000, 'critical') }],
  },
  {
    name: 'baixa chega depois do alerta',
    rounds: [
      { orders: [order(2006, 'pending', 15_000)], payments: [payment(800_006, 2006, 15_000)] },
      { orders: [order(2006, 'processing', 15_000, 9)] },
      {},
    ],
    charges: [{ paymentId: 800_006, label: 'divergent', expected: settled }],
  },
  {
    name: 'pagamento é devolvido depois do alerta',
    rounds: [
      { orders: [order(2007, 'pending', 16_000)], payments: [payment(800_007, 2007, 16_000)] },
      {},
      {
        payments: [
          payment(800_007, 2007, 16_000, {
            status: 'refunded',
            refundedCents: 16_000,
            updated: 19,
          }),
        ],
      },
    ],
    charges: [
      {
        paymentId: 800_007,
        label: 'divergent',
        expected: { case: 'resolved', resolution: 'payment_not_effective' },
      },
    ],
  },
  single(
    'aviso não chega e a tolerância vence',
    'divergent',
    open(17_000),
    order(2008, 'pending', 17_000),
    payment(800_008, 2008, 17_000, { approved: -2 }),
  ),
  {
    name: 'pagamento coletado antes do pedido',
    rounds: [
      { payments: [payment(800_009, 2009, 18_000)] },
      { orders: [order(2009, 'pending', 18_000, 9)] },
      {},
    ],
    charges: [{ paymentId: 800_009, label: 'divergent', expected: open(18_000) }],
  },
  {
    name: 'pedido e pagamento entregues em duplicata',
    rounds: [
      {
        orders: [order(2010, 'pending', 19_000), order(2010, 'pending', 19_000)],
        payments: [payment(800_010, 2010, 19_000), payment(800_010, 2010, 19_000)],
      },
      {},
      {},
    ],
    charges: [{ paymentId: 800_010, label: 'divergent', expected: open(19_000) }],
  },
  {
    name: 'versão antiga (pendente) do pagamento chega depois da aprovação',
    rounds: [
      { orders: [order(2011, 'pending', 20_000)], payments: [payment(800_011, 2011, 20_000)] },
      { payments: [payment(800_011, 2011, 20_000, { status: 'pending', updated: -70 })] },
      {},
    ],
    charges: [{ paymentId: 800_011, label: 'divergent', expected: open(20_000) }],
  },
  {
    // Depois da baixa pela primeira cobrança, o caso da segunda também encerra: a cobrança em
    // duplicidade é assunto de outra regra, ainda não implementada.
    name: 'duas cobranças do valor cheio e depois uma só baixa',
    rounds: [
      {
        orders: [order(2012, 'pending', 21_000)],
        payments: [payment(800_012, 2012, 21_000), payment(800_013, 2012, 21_000)],
      },
      {},
      { orders: [order(2012, 'processing', 21_000, 19)] },
    ],
    charges: [
      { paymentId: 800_012, label: 'divergent', expected: settled },
      { paymentId: 800_013, label: 'divergent', expected: settled },
    ],
  },
  {
    // Lacuna conhecida: a regra compara cada pagamento sozinho com o total do pedido.
    name: 'pedido pago em duas partes que somam o total',
    rounds: [
      {
        orders: [order(2013, 'pending', 22_000)],
        payments: [payment(800_014, 2013, 12_000), payment(800_015, 2013, 10_000)],
      },
      {},
      {},
    ],
    charges: [800_014, 800_015].map((paymentId) => ({
      paymentId,
      label: 'divergent',
      expected: { case: 'none', inconclusive: 'amount_mismatch' },
    })),
  },

  // Sem problema
  {
    // O pedido cancelado guarda a transação do pagamento, a prova de que a baixa aconteceu. Entrega
    // em duplicata e, na última rodada, a versão anterior ao cancelamento chega atrasada.
    name: 'loja cancela o pedido depois da baixa',
    rounds: [
      {
        orders: [paidOrder(2014, 'processing', 23_000, 800_016)],
        payments: [payment(800_016, 2014, 23_000)],
      },
      {
        orders: [
          paidOrder(2014, 'cancelled', 23_000, 800_016, 9),
          paidOrder(2014, 'cancelled', 23_000, 800_016, 9),
        ],
      },
      { orders: [paidOrder(2014, 'processing', 23_000, 800_016)] },
    ],
    charges: [{ paymentId: 800_016, label: 'clean', expected: none }],
  },
  {
    name: 'baixa chega dentro da tolerância',
    rounds: [
      {
        orders: [order(2015, 'pending', 24_000)],
        payments: [payment(800_017, 2015, 24_000, { approved: -2 })],
      },
      { orders: [order(2015, 'completed', 24_000, 1)] },
      {},
    ],
    charges: [{ paymentId: 800_017, label: 'clean', expected: none }],
  },
  single(
    'Pix ainda não pago',
    'clean',
    none,
    order(2016, 'pending', 25_000),
    payment(800_018, 2016, 25_000, { status: 'pending' }),
  ),
  single(
    'boleto vencido e pedido cancelado',
    'clean',
    none,
    paidWith('boleto', order(2017, 'cancelled', 26_000)),
    payment(800_019, 2017, 26_000, { status: 'cancelled', method: 'boleto' }),
  ),
  single(
    'cartão recusado',
    'clean',
    none,
    paidWith('card', order(2018, 'failed', 27_000)),
    payment(800_020, 2018, 27_000, { status: 'rejected', method: 'card' }),
  ),
  single(
    'pagamento e pedido reembolsados',
    'clean',
    none,
    order(2019, 'refunded', 28_000),
    payment(800_021, 2019, 28_000, { status: 'refunded', refundedCents: 28_000 }),
  ),
  single(
    'estorno total com o pagamento ainda como aprovado',
    'clean',
    none,
    order(2020, 'cancelled', 29_000),
    payment(800_022, 2020, 29_000, { refundedCents: 29_000 }),
  ),
  single(
    'cobrança contestada',
    'clean',
    none,
    order(2021, 'on-hold', 30_000),
    payment(800_023, 2021, 30_000, { status: 'charged_back' }),
  ),
  {
    name: 'primeira tentativa recusada e segunda aprovada com baixa',
    rounds: [
      {
        orders: [order(2022, 'processing', 31_000)],
        payments: [
          payment(800_024, 2022, 31_000, { status: 'rejected' }),
          payment(800_025, 2022, 31_000),
        ],
      },
      {},
      {},
    ],
    charges: [800_024, 800_025].map((paymentId) => ({ paymentId, label: 'clean', expected: none })),
  },
  {
    name: 'versão antiga (pendente) do pedido chega depois da baixa',
    rounds: [
      { orders: [order(2023, 'processing', 32_000)], payments: [payment(800_026, 2023, 32_000)] },
      { orders: [order(2023, 'pending', 32_000, -80)] },
      {},
    ],
    charges: [{ paymentId: 800_026, label: 'clean', expected: none }],
  },
  {
    name: 'versão antiga (aprovada) do pagamento chega depois do reembolso',
    rounds: [
      {
        orders: [order(2024, 'cancelled', 33_000)],
        payments: [
          payment(800_027, 2024, 33_000, {
            status: 'refunded',
            refundedCents: 33_000,
            approved: -32,
            updated: -30,
          }),
        ],
      },
      { payments: [payment(800_027, 2024, 33_000, { approved: -32 })] },
      {},
    ],
    charges: [{ paymentId: 800_027, label: 'clean', expected: none }],
  },

  // Ambíguos
  single(
    'pagamento avulso, sem referência a pedido',
    'ambiguous',
    { case: 'none', inconclusive: 'no_order_reference' },
    null,
    payment(800_028, 0, 34_000, { reference: null }),
  ),
  single(
    'referência com o prefixo de outra loja',
    'ambiguous',
    { case: 'none', inconclusive: 'no_order_reference' },
    order(2025, 'pending', 35_000),
    payment(800_029, 2025, 35_000, { reference: 'LOJA2-2025' }),
  ),
  single(
    'referência a um pedido que a loja não devolve',
    'ambiguous',
    { case: 'none', inconclusive: 'order_not_found' },
    null,
    payment(800_030, 2999, 36_000),
  ),
  single(
    'valor pago diferente do total do pedido',
    'ambiguous',
    { case: 'none', inconclusive: 'amount_mismatch' },
    order(2026, 'pending', 37_000),
    payment(800_031, 2026, 35_000),
  ),
  single(
    'pedido em status que a regra não conhece',
    'ambiguous',
    { case: 'none', inconclusive: 'order_status_unknown' },
    order(2027, 'trash', 38_000),
    payment(800_032, 2027, 38_000),
  ),
  {
    name: 'aprovado há pouco, ainda dentro da tolerância',
    rounds: [
      {},
      {},
      {
        orders: [order(2028, 'pending', 39_000, 17)],
        payments: [payment(800_033, 2028, 39_000, { approved: 18 })],
      },
    ],
    charges: [
      { paymentId: 800_033, label: 'ambiguous', expected: { case: 'none', waiting: true } },
    ],
  },
];
