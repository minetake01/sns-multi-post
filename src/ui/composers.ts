import type { Service } from '../core/model';

/** Submit buttons of the composers, including the previous generation still served to some users. */
export const SUBMIT_BUTTONS: Record<Service, string> = {
  x: '[data-composer] button[class*="bg-btn-primary"], [data-testid=tweetButton], [data-testid=tweetButtonInline]',
  bluesky: '[data-testid=composerPublishBtn]',
  misskey: '[data-testid=post-form-submit], [data-cy-open-post-form-submit]',
  mastodon: 'form:has(#composer-text) button[type=submit], .compose-form button[type=submit]',
};

const TAG = 'sns-multi-post';

/** The button, or the outermost box around it that would stack a neighbor above it instead of beside it. */
function besideOf(button: Element): Element {
  let element = button;
  for (let parent = element.parentElement; parent; parent = element.parentElement) {
    const { display, flexDirection } = getComputedStyle(parent);
    if (!display.endsWith('flex') || !flexDirection.startsWith('column')) break;
    element = parent;
  }
  return element;
}

/** Keeps one host element beside every submit button while the page re-renders. */
export function followComposers(service: Service, mount: (root: ShadowRoot) => () => void) {
  const mounted = new Map<HTMLElement, () => void>();
  const selector = SUBMIT_BUTTONS[service];
  const sync = () => {
    const anchors = new Set(Array.from(document.querySelectorAll(selector), besideOf));
    for (const [host, unmount] of mounted)
      if (!host.isConnected || !host.nextElementSibling || !anchors.has(host.nextElementSibling)) {
        unmount();
        host.remove();
        mounted.delete(host);
      }
    for (const anchor of anchors) {
      if (anchor.previousElementSibling?.localName === TAG) continue;
      const host = document.createElement(TAG);
      host.style.cssText = 'display:inline-flex;align-items:center;flex:none;margin-inline:4px';
      anchor.before(host);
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
