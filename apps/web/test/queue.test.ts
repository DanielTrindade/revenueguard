// A fila renderizada no servidor do teste, com o endereço simulado.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { ExceptionQueue } from '../src/components/exception-queue';
import { FilterProvider } from '../src/components/filter-state';
import { PanelNav, type View } from '../src/components/panel-nav';
import { attempt, exceptionCase, response } from './fixtures';

let address = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(address) }));
beforeEach(() => {
  address = '';
});

const cases = [
  exceptionCase(),
  { ...exceptionCase(), id: 2, orderId: '1019', currency: 'USD', refundedCents: 100 },
  {
    ...exceptionCase(),
    id: 3,
    orderId: '1020',
    corrections: [attempt({ status: 'uncertain' })],
  },
];

const render = (view: View = 'pending') =>
  renderToStaticMarkup(
    createElement(
      FilterProvider,
      null,
      createElement(PanelNav, { view }),
      createElement(ExceptionQueue, {
        result: { ok: true, data: response({ cases }) },
        now: new Date('2026-12-29T12:01:00.000Z'),
      }),
    ),
  );

const count = (html: string, text: string) => html.split(text).length - 1;

test('todo caso mostra a ação proposta', () => {
  const html = render();
  expect(count(html, 'Ação proposta: ')).toBe(cases.length);
  expect(html).toContain('Ação proposta: dar baixa no pedido');
  expect(html).toContain('Ação proposta: conferir o reembolso');
  expect(html).toContain('Ação proposta: consultar a tentativa em aberto');
});

test('o filtro esconde o cartão sem tirar do documento nem renumerar', () => {
  address = 'moeda=USD';
  const html = render();
  expect(count(html, '<li hidden="">')).toBe(2);
  expect(html).toContain('1. Pedido 1018');
  expect(html).toContain('2. Pedido 1019');
  expect(html).toContain('Mostrando 1 de 3 casos.');
  expect(html).toContain('Casos pendentes (1 de 3)');
});

test('filtro sem resultado não se confunde com fila vazia', () => {
  address = 'prioridade=critical';
  const html = render();
  expect(html).toContain('Nenhum caso com esses filtros');
  expect(html).toContain('Limpar<span class="sr-only"> filtros</span>');
  expect(html).not.toContain('Nenhum caso aberto');
});

test('os filtros acompanham a troca de visão, e "Pendentes" nos pendentes limpa', () => {
  address = 'moeda=USD';
  expect(render('pending')).toContain('href="/resolvidos?moeda=USD"');
  expect(render('pending')).toContain('href="/"');
  expect(render('resolved')).toContain('href="/?moeda=USD"');
});
