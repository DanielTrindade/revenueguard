import type { MetaConfig } from './adapters/meta.ts';
import type { CorrectionConfig } from './corrections.ts';
import type { CycleConfig } from './cycle.ts';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável de ambiente ausente: ${name}`);
  return value;
}

export function positive(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!(value > 0)) throw new Error(`${name} precisa ser um número maior que zero`);
  return value;
}

export function cycleConfig(): CycleConfig {
  return {
    woocommerce: {
      url: required('WOOCOMMERCE_URL'),
      consumerKey: required('WOOCOMMERCE_CONSUMER_KEY'),
      consumerSecret: required('WOOCOMMERCE_CONSUMER_SECRET'),
    },
    mercadoPago: {
      url: required('MERCADO_PAGO_URL'),
      accessToken: required('MERCADO_PAGO_ACCESS_TOKEN'),
      referencePrefix: process.env.MERCADO_PAGO_REFERENCE_PREFIX || 'WC-',
    },
    toleranceMs: positive('SETTLEMENT_TOLERANCE_MINUTES', 5) * 60_000,
  };
}

/** `null` desliga as correções, que é o padrão: só `simulator` as habilita. */
export function correctionConfig(): CorrectionConfig | null {
  if (process.env.CORRECTIONS_TARGET !== 'simulator') return null;
  const { woocommerce, mercadoPago } = cycleConfig();
  return { woocommerce, mercadoPago };
}

/** `null` sem `META_API_URL`: a coleta de anúncios é opcional e não tem destino padrão. */
export function metaConfig(): MetaConfig | null {
  const url = process.env.META_API_URL;
  if (!url) return null;
  const accountId = required('META_AD_ACCOUNT_ID').replace(/^act_/, '');
  if (!/^\d+$/.test(accountId)) throw new Error('META_AD_ACCOUNT_ID precisa ser numérico');
  return { url, accessToken: required('META_ACCESS_TOKEN'), accountId };
}
