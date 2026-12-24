import { Failure } from '../core/fault';

type Sign = (host: string, path: string, method: string) => Promise<string>;

/** Borrows the page's own request signer, which X requires on writes. */
export async function findSigner(): Promise<Sign> {
  const modern = performance
    .getEntriesByType('resource')
    .map((entry) => entry.name)
    .find((name) => /\/x-web\/assets\/startup-dynamic-[\w-]+\.js$/.test(name));
  if (modern) {
    const exports: Record<string, unknown> = await import(/* @vite-ignore */ modern);
    for (const value of Object.values(exports)) {
      if (typeof value !== 'function') continue;
      const source = Function.prototype.toString.call(value);
      if (
        source.startsWith('async function') &&
        source.includes('`https://${') &&
        source.includes('toUpperCase')
      )
        return value as Sign;
    }
  }
  const chunks = (
    window as unknown as { webpackChunk_twitter_responsive_web?: { push(chunk: unknown): void } }
  ).webpackChunk_twitter_responsive_web;
  if (chunks) {
    // biome-ignore lint/suspicious/noExplicitAny: webpack runtime
    let load: any;
    chunks.push([
      [Symbol()],
      {},
      (runtime: unknown) => {
        load = runtime;
      },
    ]);
    for (const [id, factory] of Object.entries(load.m)) {
      const source = Function.prototype.toString.call(factory);
      if (!source.includes('rweb_client_transaction_id_enabled') || !source.includes('jf.x.com')) continue;
      const sign = Object.values(load(id)).find(
        (value) => typeof value === 'function' && value.length === 3 && String(value).startsWith('async'),
      );
      if (sign) return sign as Sign;
    }
  }
  throw new Failure('signer-missing', 'Xの画面の仕組みが変わったため、投稿に必要な署名を作れません');
}

export async function sign(path: string, method: string): Promise<string> {
  const signature = await (await findSigner())('x.com', path, method);
  // X encodes a generator failure as base64 "e:<message>".
  const decoded = signature.length % 4 ? '' : atob(signature);
  if (!signature || decoded.startsWith('e:'))
    throw new Failure('signer-failed', `Xの署名を作れませんでした ${decoded}`.trim());
  return signature;
}
