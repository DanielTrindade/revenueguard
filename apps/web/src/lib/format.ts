/** Fuso da loja: define como as datas, guardadas em UTC, aparecem no painel. */
export const STORE_TIME_ZONE = 'America/Sao_Paulo';

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: STORE_TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'short',
});

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** Recebe centavos inteiros e entrega o decimal como texto, sem passar por ponto flutuante. */
export function formatMoney(cents: number, currency: string): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`Centavos inválidos: ${cents}`);
  const digits = String(cents).padStart(3, '0');
  const decimal = `${digits.slice(0, -2)}.${digits.slice(-2)}` as `${number}`;
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(decimal);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const plural = (count: number, unit: string) => `há ${count} ${unit}${count === 1 ? '' : 's'}`;

/** Tempo decorrido, sempre arredondado para baixo. */
export function formatElapsed(iso: string, now: Date): string {
  const elapsed = now.getTime() - new Date(iso).getTime();
  if (elapsed < MINUTE) return 'há menos de 1 minuto';
  if (elapsed < HOUR) return plural(Math.floor(elapsed / MINUTE), 'minuto');
  if (elapsed < DAY) return plural(Math.floor(elapsed / HOUR), 'hora');
  return plural(Math.floor(elapsed / DAY), 'dia');
}
