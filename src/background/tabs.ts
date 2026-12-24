import { browser } from '#imports';
import { Failure } from '../core/fault';
import type { AgentRequest } from '../core/messages';

const READY_TIMEOUT = 45_000;

// biome-ignore lint/suspicious/noExplicitAny: the reply type depends on the request
export const ask = (tab: number, message: AgentRequest): Promise<any> =>
  browser.tabs.sendMessage(tab, message);

type Need = 'session' | 'app';

async function ready(tab: number, need: Need): Promise<boolean> {
  try {
    const reply = await Promise.race([
      ask(tab, { type: 'ping' }),
      new Promise<undefined>((resolve) => setTimeout(resolve, 3000)),
    ]);
    return Boolean(reply && (need === 'session' || reply.app));
  } catch {
    // No content script in this tab yet.
    return false;
  }
}

/** Uses an open tab of the host, or a temporary background tab that is closed afterwards. */
export async function withTab<T>(host: string, need: Need, work: (tab: number) => Promise<T>): Promise<T> {
  for (const tab of await browser.tabs.query({ url: `https://${host}/*`, discarded: false }))
    if (tab.id !== undefined && (await ready(tab.id, need))) return work(tab.id);

  const path = need === 'app' ? 'home' : 'robots.txt';
  const { id } = await browser.tabs.create({ url: `https://${host}/${path}`, active: false });
  if (id === undefined) throw new Failure('tab-unavailable', '作業用のタブを開けませんでした');
  try {
    const deadline = Date.now() + READY_TIMEOUT;
    while (!(await ready(id, need))) {
      if (Date.now() > deadline) throw new Failure('tab-unavailable', `${host} を開けませんでした`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return await work(id);
  } finally {
    // The user may have closed it already.
    await browser.tabs.remove(id).catch(() => undefined);
  }
}
