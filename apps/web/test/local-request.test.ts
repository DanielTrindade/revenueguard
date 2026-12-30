import { expect, test } from 'vitest';
import { isFromPanel, isLocalHost } from '../src/lib/local-request';

test.each([
  ['127.0.0.1:3000', true],
  ['localhost:3000', true],
  ['[::1]:3000', true],
  ['site.example:3000', false],
  ['127.0.0.1.site.example', false],
  ['localhost@site.example', false],
  [null, false],
])('Host %s', (host, local) => {
  expect(isLocalHost(host)).toBe(local);
});

const host = '127.0.0.1:3000';
const origin = `http://${host}`;

test.each([
  ['do próprio painel', { host, origin, 'sec-fetch-site': 'same-origin' }, true],
  ['sem Sec-Fetch-Site', { host, origin }, true],
  ['sem Origin', { host }, false],
  ['de outro site', { host, origin: 'http://site.example' }, false],
  ['de outra porta local', { host, origin: 'http://127.0.0.1:8080' }, false],
  ['de outro nome local', { host, origin: 'http://localhost:3000' }, false],
  ['com Origin opaco', { host, origin: 'null' }, false],
  ['marcado como outro site', { host, origin, 'sec-fetch-site': 'cross-site' }, false],
  [
    'de um domínio apontado para a máquina',
    { host: 'site.example:3000', origin: 'http://site.example:3000' },
    false,
  ],
] as [string, Record<string, string>, boolean][])('pedido %s', (_, headers, allowed) => {
  expect(isFromPanel(new Headers(headers))).toBe(allowed);
});
