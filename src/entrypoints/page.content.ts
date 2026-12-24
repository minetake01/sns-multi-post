import { blueskyTaps } from '../capture/bluesky';
import { mastodonTaps } from '../capture/mastodon';
import { misskeyTaps } from '../capture/misskey';
import { type Gate, type Tap, tapNetwork } from '../capture/network';
import { xTaps } from '../capture/x';
import { sign } from '../capture/x-signer';
import { type Captured, CHANNEL, type PageMessage, X_SESSION_LOCK } from '../core/messages';

const cookie = (name: string) => document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1];

const send = (message: PageMessage) => window.postMessage(message, location.origin);
const emit = (publication: Captured) => send({ channel: CHANNEL, type: 'published', publication });

/** Keeps the user's own requests on their account while the agent has switched to another one. */
const xGate: Gate = {
  matches: (url, method) =>
    url.pathname.includes('/media/upload') ||
    (method !== 'GET' && /\/graphql\/[^/]+\/|\/cards\/create|\/media\/metadata/.test(url.pathname)),
  run: (request) =>
    navigator.locks.request(X_SESSION_LOCK, { mode: 'shared' }, () => request(cookie('ct0'))) as never,
};

export default defineContentScript({
  matches: ['https://x.com/*', 'https://bsky.app/*', 'https://misskey.io/*', 'https://mastodon.social/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const fail = (error: unknown) =>
      send({
        channel: CHANNEL,
        type: 'capture-failed',
        message: error instanceof Error ? error.message : String(error),
      });
    let taps: Tap[];
    if (location.host === 'x.com') {
      // X loads more files than the default buffer keeps, and the agent looks its bundles up there.
      performance.setResourceTimingBufferSize(5000);
      const viewer = () => {
        const id = decodeURIComponent(cookie('twid') ?? '').match(/u=(\d+)/)?.[1];
        if (!id) throw new Error('Xのログイン中アカウントを確認できませんでした');
        return id;
      };
      taps = xTaps(viewer, emit);
      window.addEventListener('message', async ({ source, data }: MessageEvent<PageMessage>) => {
        if (source !== window || data?.channel !== CHANNEL || data.type !== 'sign') return;
        const { id, path, method } = data;
        try {
          send({ channel: CHANNEL, type: 'signed', id, signature: await sign(path, method) });
        } catch (error) {
          send({ channel: CHANNEL, type: 'signed', id, error: String((error as Error).message) });
        }
      });
    } else if (location.host === 'bsky.app') taps = blueskyTaps(emit);
    else taps = [...misskeyTaps(emit), ...mastodonTaps(emit)];
    tapNetwork(taps, fail, location.host === 'x.com' ? xGate : undefined);
  },
});
