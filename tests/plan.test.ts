import { describe, expect, it } from 'vitest';
import type {
  Account,
  Item,
  Limits,
  LinkedPost,
  Media,
  Publication,
  Replier,
  Service,
} from '../src/core/model';
import { type Plan, plan } from '../src/core/plan';

const NOW = Date.UTC(2026, 11, 24);
const limits: Record<Service, Limits> = {
  x: {
    text: 280,
    media: 4,
    pollOptions: 4,
    pollOptionLength: 25,
    pollMinSeconds: 300,
    pollMaxSeconds: 604800,
    nativeQuote: true,
  },
  bluesky: {
    text: 300,
    media: 10,
    pollOptions: 0,
    pollOptionLength: 0,
    pollMinSeconds: 0,
    pollMaxSeconds: 0,
    nativeQuote: true,
  },
  misskey: {
    text: 3000,
    media: 16,
    pollOptions: 10,
    pollOptionLength: 50,
    pollMinSeconds: 1,
    pollMaxSeconds: Infinity,
    nativeQuote: true,
  },
  mastodon: {
    text: 500,
    media: 4,
    pollOptions: 4,
    pollOptionLength: 50,
    pollMinSeconds: 300,
    pollMaxSeconds: 2629746,
    nativeQuote: true,
  },
};
const account = (service: Service): Account => ({
  service,
  host: `${service}.example`,
  id: 'target',
  handle: 'target',
  name: 'target',
  limits: limits[service],
});
const media = (kind: Media['kind']): Media => ({ blob: new Blob(['x']), kind, alt: '' });
const item = (value: Partial<Item> = {}): Item => ({ text: '本文', media: [], ...value });
const publication = (value: Partial<Publication> = {}): Publication => ({
  author: { service: 'x', host: 'x.com', id: 'me' },
  items: [item()],
  visibility: 'public',
  replies: undefined,
  quotes: 'everyone',
  ...value,
});
const none = () => undefined;
const run = (
  value: Publication,
  service: Service,
  copyOf: (id: string) => LinkedPost | undefined = none,
): Plan => plan(value, account(service), copyOf, NOW);
const published = (value: Plan) => {
  if (value.kind !== 'publish') throw new Error(value.reason);
  return value;
};

describe('公開範囲を広げない', () => {
  it('フォロワー限定はXとBlueskyに投稿しない', () => {
    const value = publication({ visibility: 'followers' });
    expect([run(value, 'x').kind, run(value, 'bluesky').kind]).toEqual(['skip', 'skip']);
    expect(published(run(value, 'mastodon')).thread.visibility).toBe('followers');
  });
  it('相手を限定した投稿はどこにも投稿しない', () => {
    for (const service of ['x', 'bluesky', 'misskey', 'mastodon'] as const)
      expect(run(publication({ visibility: 'restricted' }), service).kind).toBe('skip');
  });
});

describe('返信と引用', () => {
  const copy = { head: { id: 'head', url: 'https://t/head' }, tail: { id: 'tail', url: 'https://t/tail' } };
  it('他人への返信は投稿しない', () => {
    expect(run(publication({ replyTo: 'stranger' }), 'bluesky').kind).toBe('skip');
  });
  it('同時投稿した自分の投稿への返信は、投稿先の末尾につなげる', () => {
    expect(published(run(publication({ replyTo: 'own' }), 'bluesky', () => copy)).thread.replyTo).toBe(
      'tail',
    );
  });
  it('対応する投稿がある引用はその投稿を引用し、なければURLを添える', () => {
    const value = publication({ items: [item({ quote: { id: 'q', url: 'https://x.com/i/status/1' } })] });
    expect(published(run(value, 'misskey', () => copy)).thread.parts[0]?.quoteId).toBe('head');
    expect(published(run(value, 'misskey')).thread.parts[0]?.text).toContain('https://x.com/i/status/1');
  });
});

describe('返信制限は狭い側に寄せる', () => {
  it.each([
    ['x', ['following', 'mentioned'], ['following']],
    ['x', ['followers'], ['mentioned']],
    ['x', [], ['mentioned']],
    ['bluesky', ['verified'], ['mentioned']],
    ['bluesky', [], []],
  ] as const)('%s: %j → %j', (service, from, to) => {
    expect(published(run(publication({ replies: [...from] }), service)).thread.replies).toEqual(to);
  });
  it('再現できないサービスでは、その旨を伝える', () => {
    expect(published(run(publication({ replies: [] }), 'misskey')).notices).toHaveLength(1);
  });
});

describe('投票', () => {
  const poll = { options: ['はい', 'いいえ'], multiple: false, seconds: 86400 };
  it('対応サービスでは投票のまま渡す', () => {
    expect(
      published(run(publication({ items: [item({ poll })] }), 'mastodon')).thread.parts[0]?.poll,
    ).toEqual(poll);
  });
  it('Blueskyと選択肢が多すぎるXでは本文に書く', () => {
    const many = { ...poll, options: ['1', '2', '3', '4', '5'] };
    expect(
      published(run(publication({ items: [item({ poll })] }), 'bluesky')).thread.parts[0]?.text,
    ).toContain('・はい');
    expect(
      published(run(publication({ items: [item({ poll: many })] }), 'x')).thread.parts[0]?.text,
    ).toContain('・5');
  });
  it('期限なしの投票は上限の期間にする', () => {
    const value = publication({ items: [item({ poll: { ...poll, seconds: undefined } })] });
    expect(published(run(value, 'x')).thread.parts[0]?.poll?.seconds).toBe(604800);
    expect(published(run(value, 'misskey')).thread.parts[0]?.poll?.seconds).toBeUndefined();
  });
  it('投票と画像を併用できないサービスでは、画像を次の投稿に回す', () => {
    const parts = published(run(publication({ items: [item({ poll, media: [media('image')] })] }), 'x'))
      .thread.parts;
    expect(parts.map((part) => [Boolean(part.poll), part.media.length])).toEqual([
      [true, 0],
      [false, 1],
    ]);
  });
});

describe('添付の分割', () => {
  it.each([
    ['x', ['image', 'image', 'image', 'image', 'image'], [4, 1]],
    ['bluesky', ['image', 'video', 'image'], [1, 1, 1]],
    ['mastodon', ['image', 'gif', 'video'], [2, 1]],
  ] as const)('%s: %j → %j', (service, kinds, sizes) => {
    const value = publication({ items: [item({ media: kinds.map(media) })] });
    expect(published(run(value, service)).thread.parts.map((part) => part.media.length)).toEqual(sizes);
  });
});

describe('予約投稿を預ける先', () => {
  const at = (minutes: number, items = [item()]) =>
    publication({ scheduledAt: NOW + minutes * 60_000, items });
  it.each([
    ['x', at(60), 'service'],
    ['misskey', at(60), 'service'],
    ['mastodon', at(60), 'service'],
    ['mastodon', at(3), 'local'],
    ['bluesky', at(60), 'local'],
    ['x', at(60, [item(), item()]), 'service'],
    ['x', { ...at(60), replies: [] as Replier[] }, 'local'],
    ['misskey', at(60, [item(), item()]), 'local'],
  ] as const)('%s', (service, value, expected) => {
    expect(published(run(value, service)).delivery).toBe(expected);
  });
});
