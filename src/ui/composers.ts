import type { Service } from '../core/model';

/** Submit buttons of the composers, including the previous generation still served to some users. */
export const SUBMIT_BUTTONS: Record<Service, string> = {
  x: '[data-composer] button[class*="bg-btn-primary"], [data-testid=tweetButton], [data-testid=tweetButtonInline]',
  bluesky: '[data-testid=composerPublishBtn]',
  misskey: '[data-testid=post-form-submit], [data-cy-open-post-form-submit]',
  mastodon: 'form:has(#composer-text) button[type=submit], .compose-form button[type=submit]',
};

const TAG = 'sns-multi-post';

/** Keeps one host element in front of every submit button while the page re-renders. */
export function followComposers(service: Service, mount: (root: ShadowRoot) => () => void) {
  const mounted = new Map<HTMLElement, () => void>();
  const selector = SUBMIT_BUTTONS[service];
  const sync = () => {
    for (const [host, unmount] of mounted)
      if (!host.isConnected || !host.nextElementSibling?.matches(selector)) {
        unmount();
        host.remove();
        mounted.delete(host);
      }
    for (const button of document.querySelectorAll(selector)) {
      if (button.previousElementSibling?.localName === TAG) continue;
      const host = document.createElement(TAG);
      host.style.cssText = 'display:inline-flex;align-items:center;flex:none;margin-inline:4px';
      button.before(host);
      mounted.set(host, mount(host.attachShadow({ mode: 'open' })));
    }
  };
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
  sync();
}
