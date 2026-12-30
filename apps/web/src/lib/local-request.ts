// Sem login, quem decide se um pedido é local são o `Host` e o `Origin` enviados pelo navegador.

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Barra um domínio apontado para 127.0.0.1, que chegaria ao painel com o próprio nome no `Host`. */
export function isLocalHost(host: string | null): boolean {
  const name = host?.match(/^(\[[^\]]*\]|[^:]*)(:\d+)?$/)?.[1];
  return name !== undefined && LOCAL_HOSTNAMES.has(name.toLowerCase());
}

/**
 * Só uma página do próprio painel aciona uma escrita: o `Origin` precisa ser o endereço local
 * acessado, inclusive a porta.
 */
export function isFromPanel(headers: Pick<Headers, 'get'>): boolean {
  const host = headers.get('host');
  const site = headers.get('sec-fetch-site');
  return (
    isLocalHost(host) &&
    headers.get('origin') === `http://${host}` &&
    (site === null || site === 'same-origin')
  );
}
