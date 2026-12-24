import { browser } from '#imports';
import type { HostStatus } from '../core/messages';
import type { Server } from '../core/model';
import { allHosts, DEFAULT_SERVERS, hostStatuses, servers } from '../core/settings';
import { ask, withTab } from './tabs';

const builtIn = new Set(['x.com', 'bsky.app', ...DEFAULT_SERVERS.map((server) => server.host)]);

let saving = Promise.resolve();

export function saveStatus(host: string, status: HostStatus): Promise<void> {
  saving = saving.then(async () => {
    await hostStatuses.setValue({ ...(await hostStatuses.getValue()), [host]: status });
  });
  return saving;
}

async function refresh(host: string) {
  const allowed = await browser.permissions.contains({ origins: [`https://${host}/*`] });
  const status: HostStatus = allowed
    ? await withTab(host, 'session', (tab) => ask(tab, { type: 'accounts' })).catch((error: Error) => ({
        error: error.message,
      }))
    : { error: 'アクセスが許可されていません' };
  await saveStatus(host, status);
}

/** Asks every configured service which accounts are logged in. */
export async function discover() {
  await Promise.all((await allHosts()).map(({ host }) => refresh(host)));
}

async function identify(host: string): Promise<Server['service']> {
  const meta = await fetch(`https://${host}/api/meta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"detail":false}',
  });
  if (meta.ok && 'maxNoteTextLength' in (await meta.json())) return 'misskey';
  const instance = await fetch(`https://${host}/api/v2/instance`);
  if (instance.ok && (await instance.json()).configuration?.statuses) return 'mastodon';
  throw new Error(`${host} はMisskeyでもMastodonでもないようです`);
}

const adding = new Map<string, Promise<void>>();

/**
 * Reached both from the popup and from the permission event: Firefox closes the popup while asking,
 * and no event fires when access was already granted.
 */
export function addServer(host: string): Promise<void> {
  let running = adding.get(host);
  if (!running) {
    running = add(host).finally(() => adding.delete(host));
    adding.set(host, running);
  }
  return running;
}

async function add(host: string) {
  if (!builtIn.has(host)) {
    let service: Server['service'];
    try {
      service = await identify(host);
    } catch (error) {
      await browser.permissions.remove({ origins: [`https://${host}/*`] });
      throw error;
    }
    const others = (await servers.getValue()).filter((server) => server.host !== host);
    await servers.setValue([...others, { host, service }]);
    await registerScripts();
  }
  await refresh(host);
}

export async function removeServer(host: string) {
  if (builtIn.has(host)) return;
  await servers.setValue((await servers.getValue()).filter((server) => server.host !== host));
  const { [host]: _, ...statuses } = await hostStatuses.getValue();
  await hostStatuses.setValue(statuses);
  await registerScripts();
  await browser.permissions.remove({ origins: [`https://${host}/*`] });
}

export async function registerScripts() {
  const matches = (await servers.getValue())
    .filter((server) => !builtIn.has(server.host))
    .map((server) => `https://${server.host}/*`);
  await browser.scripting.unregisterContentScripts();
  if (!matches.length) return;
  await browser.scripting.registerContentScripts([
    { id: 'page', matches, js: ['content-scripts/page.js'], world: 'MAIN', runAt: 'document_start' },
    { id: 'agent', matches, js: ['content-scripts/agent.js'], runAt: 'document_idle' },
  ]);
}
