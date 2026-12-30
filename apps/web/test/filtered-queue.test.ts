// A árvore que a fila devolve, sem DOM: dá para ver o que o React manteria montado entre um filtro
// e outro, e o que cada seletor grava. Clique e envio de verdade não são cobertos aqui.
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { FilteredQueue } from '../src/components/filtered-queue';
import type { Filters } from '../src/lib/filters';

let filters: Filters = {};
const apply = vi.fn((next: Filters) => {
  filters = next;
});
vi.mock('../src/components/filter-state', () => ({ useFilters: () => ({ filters, apply }) }));
beforeEach(() => {
  filters = {};
  apply.mockClear();
});

const entries = [
  { id: 1, priority: 'high', currency: 'BRL', rule: 'a', card: createElement('p', null, 'um') },
  {
    id: 2,
    priority: 'critical',
    currency: 'USD',
    rule: 'b',
    card: createElement('p', null, 'dois'),
  },
] as const;

type Props = Record<string, unknown> & { children?: ReactNode };
type Found = { element: ReactElement<Props>; path: string };

/** Todos os elementos, cada um com a posição e a chave pelas quais o React o reconhece. */
function walk(node: ReactNode, path = ''): Found[] {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) =>
      walk(child, `${path}/${isValidElement(child) ? (child.key ?? index) : index}`),
    );
  }
  if (!isValidElement<Props>(node)) return [];
  const type = typeof node.type === 'string' ? node.type : 'componente';
  return [{ element: node, path }, ...walk(node.props.children, `${path}>${type}`)];
}

let tree: ReactNode;
/** Chama a fila dentro de um componente, para os hooks dela valerem, e guarda o que devolveu. */
const Probe = () => {
  tree = FilteredQueue({ entries: [...entries] });
  return null;
};

function draw() {
  renderToStaticMarkup(createElement(Probe));
  return walk(tree);
}

const items = () => draw().filter(({ element }) => element.type === 'li');
const hasClear = () => draw().some(({ element }) => element.props.onClick !== undefined);
const select = (id: string) => {
  const found = draw().find(({ element }) => element.props.id === id);
  return found?.element.props.onChange as (value: string | undefined) => void;
};

test('filtrar só esconde: o cartão volta no mesmo lugar da árvore', () => {
  const before = items();
  filters = { currency: 'USD' };
  const filtered = items();
  filters = {};
  const after = items();

  expect(filtered.map(({ element }) => element.props.hidden)).toEqual([true, false]);
  for (const drawn of [filtered, after]) {
    expect(drawn.map(({ path }) => path)).toEqual(before.map(({ path }) => path));
    // O mesmo elemento de cartão, dentro do mesmo item: o React não desmonta.
    drawn.forEach(({ element }, index) => {
      expect(element.props.children).toBe(entries[index]?.card);
    });
  }
});

describe('voltar o último filtro para "Todas"', () => {
  test.each([
    ['filter-priority', 'priority', 'high'],
    ['filter-currency', 'currency', 'BRL'],
    ['filter-rule', 'rule', 'a'],
  ])('%s tira o "Limpar" e a contagem filtrada', (id, key, value) => {
    select(id)(value);
    expect(apply).toHaveBeenLastCalledWith({ [key]: value });
    expect(hasClear()).toBe(true);
    select(id)(undefined);
    expect(apply).toHaveBeenLastCalledWith({ [key]: undefined });
    expect(hasClear()).toBe(false);
    expect(renderToStaticMarkup(createElement(FilteredQueue, { entries: [...entries] }))).toContain(
      'Casos pendentes (2)',
    );
  });
});
