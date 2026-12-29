/** Converte um decimal ("24.50" ou 24.5) em centavos, sem aritmética de ponto flutuante. */
export function toCents(value: string | number): number {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
  const fraction = (match?.[2] ?? '').replace(/0+$/, '');
  if (!match || fraction.length > 2) throw new Error(`Valor monetário inválido: ${value}`);
  const cents = Number(`${match[1]}${fraction.padEnd(2, '0')}`);
  if (!Number.isSafeInteger(cents)) throw new Error(`Valor monetário fora do limite: ${value}`);
  return cents;
}
