const transparent = /^(?:transparent|rgba\(.*, 0\))$/;

/** Takes the page's current colors, so light, dark and custom themes all match. */
export function palette(element: Element): string {
  const page = getComputedStyle(document.body);
  let background = page.backgroundColor;
  if (transparent.test(background)) background = getComputedStyle(document.documentElement).backgroundColor;
  if (transparent.test(background)) background = 'Canvas';
  const host = (element.getRootNode() as ShadowRoot).host ?? element;
  const composer = host.closest('form, [role=dialog], [data-composer]') ?? document.body;
  const text = composer.querySelector('textarea, [contenteditable=true]') ?? composer;
  return `--bg:${background};--fg:${getComputedStyle(text).color}`;
}
