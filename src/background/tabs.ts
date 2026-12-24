import { browser } from '#imports';
import { Failure, MAX_TABS, type PageView, type TabView } from '../core/fault';
import type { AgentRequest } from '../core/messages';

const READY_TIMEOUT = 45_000;

// biome-ignore lint/suspicious/noExplicitAny: the reply type depends on the request
export const ask = (tab: number, message: AgentRequest): Promise<any> =>
  browser.tabs.sendMessage(tab, message);

type Need = 'session' | 'app';

const PATHS: Record<Need, string> = { app: '/home', session: '/robots.txt' };

function ping(tab: number): Promise<TabView['agent']> {
  return Promise.race([
    // Rejects while no content script runs in the tab.
    ask(tab, { type: 'ping' }).catch(() => 'absent') as Promise<PageView | 'absent'>,
    new Promise<'silent'>((resolve) => setTimeout(() => resolve('silent'), 3000)),
  ]);
}

/** X can only be posted to from a page whose own scripts, which sign the requests, are running. */
const usable = (agent: TabView['agent'], need: Need) =>
  typeof agent === 'object' &&
  (need === 'session' ||
    (agent.state === 'complete' && (agent.client === 'modern' || agent.client === 'legacy')));

async function whereabouts(
  tab: number,
  host: string,
  need: Need,
): Promise<Pick<TabView, 'place' | 'loading'>> {
  const found = await browser.tabs.get(tab).catch(() => undefined);
  if (!found) return { place: 'gone', loading: false };
  const loading = found.status === 'loading';
  // The browser hides the address of a page that the extension has no access to.
  const url = found.url ? URL.parse(found.url) : null;
  if (url?.host !== host) return { place: 'elsewhere', loading };
  if (url.pathname === PATHS[need]) return { place: 'requested', loading };
  if (url.pathname === '/') return { place: 'root', loading };
  return { place: /^\/(?:login|account|i\/flow)(?:\/|$)/.test(url.pathname) ? 'login' : 'other', loading };
}

/** Uses an open tab of the host, or a temporary background tab that is closed afterwards. */
export async function withTab<T>(host: string, need: Need, work: (tab: number) => Promise<T>): Promise<T> {
  const tried: TabView[] = [];
  for (const { id } of await browser.tabs.query({ url: `https://${host}/*`, discarded: false })) {
    if (id === undefined) continue;
    const agent = await ping(id);
    if (usable(agent, need)) return work(id);
    tried.push({ temporary: false, ...(await whereabouts(id, host, need)), agent });
  }

  const { id } = await browser.tabs.create({ url: `https://${host}${PATHS[need]}`, active: false });
  if (id === undefined) throw new Failure('tab-unavailable', '作業用のタブを開けませんでした');
  try {
    const deadline = Date.now() + READY_TIMEOUT;
    for (;;) {
      const agent = await ping(id);
      if (usable(agent, need)) break;
      if (Date.now() > deadline) {
        const last: TabView = { temporary: true, ...(await whereabouts(id, host, need)), agent };
        throw new Failure('tab-unavailable', `${host} を開けませんでした`, {
          tabs: [...tried.slice(0, MAX_TABS - 1), last],
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return await work(id);
  } finally {
    // The user may have closed it already.
    await browser.tabs.remove(id).catch(() => undefined);
  }
}
