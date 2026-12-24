import type { XClient } from '../core/fault';

const scripts = new Set<string>();

/** Keeps its own list, because X's previous client keeps clearing the browser's. Must start before X's scripts load. */
export function recordScripts() {
  new PerformanceObserver((list) => {
    for (const { name } of list.getEntries()) if (name.endsWith('.js')) scripts.add(name);
  }).observe({ type: 'resource', buffered: true });
}

export const loadedScripts = () => [...scripts];

/** The script of the current client that holds the request signer. */
export const signerScript = () =>
  loadedScripts().find((name) => /\/x-web\/assets\/startup-dynamic-[\w-]+\.js$/.test(name));

/** The previous client's module registry, which holds the request signer. */
export const legacyModules = () =>
  (window as unknown as { webpackChunk_twitter_responsive_web?: { push(chunk: unknown): void } })
    .webpackChunk_twitter_responsive_web;

export function servedClient(): XClient {
  if (signerScript()) return 'modern';
  return legacyModules() ? 'legacy' : 'none';
}
