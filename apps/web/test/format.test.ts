import { describe, expect, test } from 'vitest';
import { formatDateTime, formatElapsed, formatMoney } from '../src/lib/format';

// O Intl separa o símbolo do valor com espaço não separável.
const money = (cents: number, currency: string) => formatMoney(cents, currency).replace(/\s/g, ' ');

describe('formatMoney', () => {
  test('formata centavos inteiros na moeda informada', () => {
    expect(money(120_000, 'BRL')).toBe('R$ 1.200,00');
    expect(money(5, 'BRL')).toBe('R$ 0,05');
    expect(money(0, 'BRL')).toBe('R$ 0,00');
    expect(money(38_990, 'USD')).toBe('US$ 389,90');
  });

  test('não perde centavos no limite dos inteiros seguros', () => {
    expect(money(Number.MAX_SAFE_INTEGER, 'BRL')).toBe('R$ 90.071.992.547.409,91');
  });

  test('recusa valores que não são centavos inteiros', () => {
    expect(() => formatMoney(10.5, 'BRL')).toThrow();
    expect(() => formatMoney(-1, 'BRL')).toThrow();
  });
});

test('mostra a data no fuso da loja, inclusive quando o dia muda', () => {
  expect(formatDateTime('2026-12-29T01:30:00Z')).toBe('28/12/2026, 22:30');
});

test.each([
  ['2026-12-29T12:00:00Z', 'há menos de 1 minuto'],
  ['2026-12-29T12:05:00Z', 'há menos de 1 minuto'],
  ['2026-12-29T11:59:00Z', 'há 1 minuto'],
  ['2026-12-29T11:00:01Z', 'há 59 minutos'],
  ['2026-12-29T11:00:00Z', 'há 1 hora'],
  ['2026-12-28T12:00:01Z', 'há 23 horas'],
  ['2026-12-28T12:00:00Z', 'há 1 dia'],
  ['2026-12-19T12:00:00Z', 'há 10 dias'],
])('tempo decorrido desde %s: %s', (iso, expected) => {
  expect(formatElapsed(iso, new Date('2026-12-29T12:00:00Z'))).toBe(expected);
});
