/** Converte um decimal ("24.50" ou 24.5) em centavos, sem aritmética de ponto flutuante. */
export function toCents(value: string | number): number {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
  const fraction = (match?.[2] ?? '').replace(/0+$/, '');
  if (!match || fraction.length > 2) throw new Error(`Valor monetário inválido: ${value}`);
  const cents = Number(`${match[1]}${fraction.padEnd(2, '0')}`);
  if (!Number.isSafeInteger(cents)) throw new Error(`Valor monetário fora do limite: ${value}`);
  return cents;
}

/** Como `toCents`, arredondando meio centavo para cima. Só para estimativas, nunca para cobranças. */
export function toCentsRounded(value: string): number {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error(`Valor monetário inválido: ${value}`);
  const fraction = match[2] ?? '';
  const cents = toCents(`${match[1]}.${fraction.slice(0, 2) || '0'}`);
  const rounded = (fraction[2] ?? '0') >= '5' ? cents + 1 : cents;
  if (!Number.isSafeInteger(rounded)) throw new Error(`Valor monetário fora do limite: ${value}`);
  return rounded;
}
