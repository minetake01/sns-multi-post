import twitter from 'twitter-text';
import { Failure } from './fault';
import type { AccountId, Service } from './model';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (text: string) => Array.from(segmenter.segment(text), (s) => s.segment);

/** ASCII only: Japanese text often follows a URL without a space. */
export const URL_PATTERN = /https?:\/\/[\w!?/+\-~=;.,*&@#$%()'[\]:]+/g;

export function findUrls(text: string): { start: number; end: number; url: string }[] {
  return Array.from(text.matchAll(URL_PATTERN), (match) => {
    let url = match[0].replace(/[.,;:!?']+$/, '');
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
    return { start: match.index, end: match.index + url.length, url };
  });
}

export function measure(service: Service, text: string): number {
  switch (service) {
    case 'x':
      return twitter.parseTweet(text).weightedLength;
    case 'bluesky':
      return graphemes(text).length;
    case 'misskey':
      return Array.from(text).length;
    case 'mastodon':
      return graphemes(text.replace(URL_PATTERN, 'x'.repeat(23)).replace(/(@[\w.-]*\w)@[\w.-]+\w/g, '$1'))
        .length;
  }
}

const BREAKS = [/\n{2,}/g, /\n/g, /[。！？!?]+|\.(?=\s)/g, /[\s、，]+/g];

/** Splits at the most natural break in the second half of each chunk, never inside a URL. */
export function splitText(text: string, fits: (chunk: string) => boolean): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (!fits(rest)) {
    const cut = findCut(rest, fits);
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest || chunks.length === 0) chunks.push(rest);
  return chunks;
}

function findCut(text: string, fits: (chunk: string) => boolean): number {
  const urls = findUrls(text);
  const boundaries = Array.from(segmenter.segment(text), (s) => s.index + s.segment.length).filter(
    (at) => !urls.some((url) => at > url.start && at < url.end),
  );
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (fits(text.slice(0, boundaries[middle]).trimEnd())) low = middle + 1;
    else high = middle;
  }
  const limit = boundaries[low - 1];
  if (limit === undefined)
    throw new Failure('text-unsplittable', '文字数の上限に収まらないURLが含まれています');
  for (const pattern of BREAKS) {
    const cut = Array.from(text.slice(0, limit).matchAll(pattern), (m) => m.index + m[0].length)
      .filter((at) => at >= limit / 2 && !urls.some((url) => at > url.start && at < url.end))
      .at(-1);
    if (cut !== undefined) return cut;
  }
  return limit;
}

/** Rewrites service-local notation so it neither mentions a stranger nor shows raw markup elsewhere. */
export function translateText(text: string, from: AccountId, to: AccountId): string {
  if (from.service === to.service && from.host === to.host) return text;
  const plain = from.service === 'misskey' && to.service !== 'misskey' ? stripMfm(text) : text;
  return qualifyMentions(plain, from, to);
}

function qualifyMentions(text: string, from: AccountId, to: AccountId): string {
  const urls = findUrls(text);
  const outsideUrl = (at: number) => !urls.some((url) => at >= url.start && at < url.end);
  if (from.service === 'bluesky') {
    if (to.service === 'bluesky') return text;
    // Without "@", other services show the handle as text or as a link to its domain.
    return text.replace(/(?<![\w@.])@((?:[a-z\d-]+\.)+[a-z]{2,})/gi, (whole, handle, at) =>
      outsideUrl(at) ? handle : whole,
    );
  }
  return text.replace(/(?<![\w@./])@(\w+(?:[.-]\w+)*)(?!@|[\w])/g, (whole, name, at) =>
    outsideUrl(at) ? `@${name}@${from.host}` : whole,
  );
}

export function stripMfm(text: string): string {
  let result = text.replace(/<\/?(?:center|small|plain|i|b)>/g, '').replace(/\*\*(.+?)\*\*/g, '$1');
  for (;;) {
    const next = result.replace(/\$\[[\w.,=#-]+ ([^[\]]*)\]/g, '$1');
    if (next === result) return result;
    result = next;
  }
}
