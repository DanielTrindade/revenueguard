const ATTEMPTS = 4;

type RequestOptions = {
  baseDelayMs?: number | undefined;
  /**
   * Para fontes que explicam o erro no corpo: um texto marca a falha como temporária, um erro a
   * encerra e `undefined` mantém a regra pelo status.
   */
  classify?: (status: number, body: unknown) => string | PermanentHttpError | undefined;
};

/** GET com timeout e nova tentativa só para falhas temporárias (rede, 429 e 5xx). */
export function getJson(
  url: URL,
  authorization: string,
  options: RequestOptions = {},
): Promise<unknown> {
  return requestJson(url, { headers: { authorization } }, options);
}

/**
 * POST com as mesmas garantias. Como é repetido em falhas temporárias, só serve para chamadas de
 * leitura, como a consulta do Google Ads e a troca do refresh token.
 */
export function postJson(
  url: URL,
  { headers, body }: { headers: Record<string, string>; body: string },
  options: RequestOptions = {},
): Promise<unknown> {
  return requestJson(url, { method: 'POST', headers, body }, options);
}

async function requestJson(
  url: URL,
  init: { method?: string; headers: Record<string, string>; body?: string },
  { baseDelayMs = 500, classify }: RequestOptions,
): Promise<unknown> {
  // A query pode ser registrada; credenciais vão só no cabeçalho ou no corpo.
  const label = `${url.origin}${url.pathname}`;
  assertHeaderValues(label, init.headers);
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    let retryAfterMs = 0;
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...init.headers, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return await response.json();
      let verdict: string | PermanentHttpError | undefined;
      if (classify) {
        verdict = classify(response.status, await response.json().catch(() => undefined));
      } else {
        await response.body?.cancel();
      }
      if (verdict instanceof PermanentHttpError) throw verdict;
      failure = verdict ? `HTTP ${response.status} (${verdict})` : `HTTP ${response.status}`;
      if (!verdict && response.status !== 429 && response.status < 500) {
        throw new PermanentHttpError(`${label}: ${failure}`);
      }
      retryAfterMs = Number(response.headers.get('retry-after') ?? 0) * 1000 || 0;
    } catch (error) {
      if (error instanceof PermanentHttpError) throw error;
      // Um redirecionamento recusado não muda se repetido.
      if (isRefusedRedirect(error)) {
        throw new PermanentHttpError(`${label}: redirecionamento recusado`);
      }
      failure = describe(error);
    }
    if (attempt === ATTEMPTS) throw new Error(`${label}: ${failure} após ${ATTEMPTS} tentativas`);
    const backoff = baseDelayMs * 2 ** (attempt - 1);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(Math.max(backoff, retryAfterMs), 30_000)),
    );
  }
}

/** O erro do `json()` cita um trecho da resposta, que pode ter dado pessoal. */
function describe(error: unknown): string {
  if (error instanceof SyntaxError) return 'resposta não é JSON válido';
  return error instanceof Error ? error.message : String(error);
}

/**
 * Recusa antes do `fetch`: o erro dele para um cabeçalho inválido repete o valor inteiro, com a
 * credencial, e iria parar no log.
 */
function assertHeaderValues(label: string, headers: Record<string, string>): void {
  try {
    new Headers(headers);
  } catch {
    // Sem `cause`: a mensagem original é a que não pode vazar.
    throw new PermanentHttpError(`${label}: credencial com caracteres inválidos no cabeçalho`);
  }
}

/** Com `redirect: 'error'`, o `fetch` do Node só distingue o redirecionamento pela causa. */
function isRefusedRedirect(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && cause.message === 'unexpected redirect';
}

export class PermanentHttpError extends Error {}
