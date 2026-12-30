export type Order = {
  externalId: string;
  status: string;
  currency: string;
  totalCents: number;
  /** A transação gravada na baixa; vazia se a loja não registrou nenhuma. */
  transactionId: string;
  updatedAt: Date;
  /** Soma dos reembolsos registrados no pedido; `null` se a loja não os informou. */
  refundedCents: number | null;
};

export type Payment = {
  externalId: string;
  status: string;
  orderExternalId: string | null;
  currency: string;
  amountCents: number;
  refundedCents: number;
  method: string;
  approvedAt: Date | null;
  updatedAt: Date;
};

export type AdAccount = {
  platform: 'meta' | 'google';
  accountId: string;
  currency: string;
  /** Fuso em que a plataforma fecha o dia. */
  timezone: string;
  simulated: boolean;
};

/** Números que a plataforma declara para uma campanha em um dia. Não são vendas confirmadas. */
export type CampaignSnapshot = AdAccount & {
  campaignId: string;
  campaignName: string;
  day: string;
  attributionWindow: string;
  spendCents: number;
  /** Decimal em texto: a plataforma pode atribuir frações de conversão. */
  conversions: string;
  conversionValueCents: number;
};
