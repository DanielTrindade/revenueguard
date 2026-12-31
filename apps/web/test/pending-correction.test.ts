// @vitest-environment happy-dom
// Filtrar durante um envio: a fila, o cartão e a ação são os reais; a ação do servidor e o
// endereço são simulados.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ExceptionQueue } from '../src/components/exception-queue';
import { FilterProvider } from '../src/components/filter-state';
import type { CorrectionInput, Outcome } from '../src/lib/corrections';
import { exceptionCase, response } from './fixtures';

const submit = vi.fn<(input: CorrectionInput) => Promise<Outcome>>();
vi.mock('../src/app/actions', () => ({
  submitCorrection: (input: CorrectionInput) => submit(input),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.innerHTML = '<main></main>';
  root = createRoot(document.querySelector('main') as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

function find<T extends Element = HTMLElement>(selector: string, text = ''): T {
  const found = [...document.querySelectorAll<T>(selector)].find((element) =>
    element.textContent?.includes(text),
  );
  if (!found) throw new Error(`Não está na tela: ${selector} "${text}"`);
  return found;
}

const click = (element: HTMLElement) => act(async () => element.click());

/** Escolhe no seletor de verdade, com os eventos de ponteiro que ele espera. */
async function choose(id: string, option: string) {
  await click(find(`#${id}`));
  const item = await vi.waitFor(() => find('[role=option]', option));
  await act(async () => {
    for (const type of ['pointerenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      item.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
    }
    item.click();
  });
}

async function type(input: HTMLInputElement, value: string) {
  // O React só percebe a mudança pelo setter nativo seguido do evento.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('envio sem resposta com o cartão escondido: ele volta e consulta com a mesma chave', async () => {
  let lose = () => {};
  submit.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        lose = () => reject(new Error('conexão caiu'));
      }),
  );
  submit.mockResolvedValue({ kind: 'recorded', status: 'applied', reason: null });

  await act(async () =>
    root.render(
      createElement(
        FilterProvider,
        null,
        createElement(ExceptionQueue, {
          result: { ok: true, data: response({ cases: [exceptionCase()] }) },
          now: new Date('2026-12-29T12:01:00.000Z'),
        }),
      ),
    ),
  );
  const card = find('ol > li');
  const action = find('ol > li [role=status]');

  await click(find('button', 'Dar baixa no pedido 1018'));
  await type(find<HTMLInputElement>('input[id^=approver]'), 'Ana');
  await click(find('button[type=submit]', 'Aprovar baixa'));
  expect(action.textContent).toContain('aguardando a resposta');

  await choose('filter-priority', 'Crítica');
  expect(card.hidden).toBe(true);
  await act(async () => lose());

  await choose('filter-priority', 'Todas');
  expect(card.hidden).toBe(false);
  // Os mesmos nós de antes: o cartão não foi remontado.
  expect(find('ol > li')).toBe(card);
  expect(find('ol > li [role=status]')).toBe(action);
  expect(action.textContent).toContain('Resultado incerto');
  expect(submit).toHaveBeenCalledTimes(1);

  await click(find('button', 'Consultar novamente'));
  expect(submit).toHaveBeenCalledTimes(2);
  const [first, second] = submit.mock.calls.map(([input]) => input);
  expect(first).toEqual({ caseId: 1, key: 'painel-1-0', approvedBy: 'Ana' });
  expect(second).toEqual(first);
});
