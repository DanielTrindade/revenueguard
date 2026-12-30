// As proteções ligadas onde agem: na ação e no proxy, não só nas funções.
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { submitCorrection } from '../src/app/actions';
import { proxy } from '../src/proxy';

let incoming = new Headers();
vi.mock('next/headers', () => ({ headers: async () => incoming }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const calls = vi.fn(async () => new Response('{}', { status: 400 }));
beforeEach(() => vi.stubGlobal('fetch', calls));
afterEach(() => {
  vi.unstubAllGlobals();
  calls.mockClear();
});

const input = { caseId: 1, key: 'painel-1-0', approvedBy: 'Ana' };
const host = '127.0.0.1:3000';

describe('ação', () => {
  test.each([
    ['outro site', { host, origin: 'http://site.example' }],
    ['sem Origin', { host }],
    ['domínio apontado', { host: 'site.example', origin: 'http://site.example' }],
  ] as [string, Record<string, string>][])('não chama a API: %s', async (_, headers) => {
    incoming = new Headers(headers);
    expect(await submitCorrection(input)).toMatchObject({ kind: 'rejected' });
    expect(calls).not.toHaveBeenCalled();
  });

  test('do próprio painel chama a API', async () => {
    incoming = new Headers({ host, origin: `http://${host}` });
    await submitCorrection(input);
    expect(calls).toHaveBeenCalledOnce();
  });
});

describe('proxy', () => {
  const statusFor = (value: string) =>
    proxy(new NextRequest(`http://${host}/`, { headers: { host: value } })).status;

  test('recusa Host que não é local e deixa passar o local', () => {
    expect(statusFor('site.example:3000')).toBe(403);
    expect(statusFor(host)).toBe(200);
  });
});
