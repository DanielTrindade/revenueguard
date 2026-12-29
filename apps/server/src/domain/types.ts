export type Order = {
  externalId: string;
  status: string;
  currency: string;
  totalCents: number;
  updatedAt: Date;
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
