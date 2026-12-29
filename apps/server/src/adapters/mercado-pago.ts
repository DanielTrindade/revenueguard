import { toCents } from '../domain/money.ts';
import type { Payment } from '../domain/types.ts';
import { getJson } from './http.ts';

export type MercadoPagoConfig = { url: string; accessToken: string; referencePrefix: string };

type RawPayment = {
  id: number;
  status: string;
  external_reference?: string | null;
  currency_id: string;
  transaction_amount: number;
  transaction_amount_refunded?: number | null;
  payment_method_id: string;
  date_approved?: string | null;
  date_last_updated: string;
};

const LIMIT = 50;

export async function fetchPayments(config: MercadoPagoConfig, since: Date): Promise<Payment[]> {
  const payments: Payment[] = [];
  for (let offset = 0; ; ) {
    const url = new URL('/v1/payments/search', config.url);
    url.search = new URLSearchParams({
      range: 'date_last_updated',
      begin_date: since.toISOString(),
      end_date: 'NOW',
      // A data de criação não muda, então a paginação continua estável.
      sort: 'date_created',
      criteria: 'asc',
      limit: String(LIMIT),
      offset: String(offset),
    }).toString();
    const body = (await getJson(url, `Bearer ${config.accessToken}`)) as {
      paging?: { total?: number };
      results?: RawPayment[];
    };
    if (!Array.isArray(body.results) || typeof body.paging?.total !== 'number') {
      throw new Error('Mercado Pago: resposta inesperada em payments/search');
    }
    payments.push(...body.results.map((raw) => toPayment(raw, config.referencePrefix)));
    offset += body.results.length;
    if (offset >= body.paging.total) return payments;
    if (body.results.length === 0) throw new Error('Mercado Pago: paginação incompleta');
  }
}

export async function fetchPayment(config: MercadoPagoConfig, id: string): Promise<Payment> {
  const url = new URL(`/v1/payments/${encodeURIComponent(id)}`, config.url);
  const raw = (await getJson(url, `Bearer ${config.accessToken}`)) as RawPayment;
  return toPayment(raw, config.referencePrefix);
}

/** Descarta o restante do payload, que inclui dados pessoais do pagador. */
function toPayment(raw: RawPayment, prefix: string): Payment {
  return {
    externalId: String(raw.id),
    status: raw.status,
    orderExternalId: orderIdFrom(raw.external_reference, prefix),
    currency: raw.currency_id,
    amountCents: toCents(raw.transaction_amount),
    refundedCents: toCents(raw.transaction_amount_refunded ?? 0),
    method: raw.payment_method_id,
    approvedAt: raw.date_approved ? parseDate(raw.date_approved) : null,
    updatedAt: parseDate(raw.date_last_updated),
  };
}

/** O plugin oficial grava `<prefixo da loja><ID do pedido>`; o prefixo padrão é `WC-`. */
export function orderIdFrom(reference: string | null | undefined, prefix: string): string | null {
  if (!reference?.startsWith(prefix)) return null;
  const id = reference.slice(prefix.length);
  return /^\d+$/.test(id) ? id : null;
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Mercado Pago: data inválida ${value}`);
  return date;
}
