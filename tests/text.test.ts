import { describe, expect, it } from 'vitest';
import { measure, splitText, stripMfm, translateText } from '../src/core/text';

const x = { service: 'x', host: 'x.com', id: '1' } as const;
const bluesky = { service: 'bluesky', host: 'bsky.app', id: 'did:plc:a' } as const;
const misskey = { service: 'misskey', host: 'misskey.io', id: 'a' } as const;
const mastodon = { service: 'mastodon', host: 'mstdn.jp', id: '1' } as const;

describe('文字数の数え方', () => {
  it('Xは全角を2文字、URLを23文字として数える', () => {
    expect(measure('x', 'あa')).toBe(3);
    expect(measure('x', `https://example.com/${'a'.repeat(100)}`)).toBe(23);
  });
  it('Blueskyは絵文字の連なりを1文字として数える', () => {
    expect(measure('bluesky', '👨‍👩‍👧あ')).toBe(2);
  });
  it('MastodonはURLを23文字とし、メンションのサーバー名を数えない', () => {
    expect(measure('mastodon', `https://example.com/${'a'.repeat(100)}`)).toBe(23);
    expect(measure('mastodon', '@user@example.com')).toBe(5);
  });
});

describe('長文の分割', () => {
  const within = (limit: number) => (text: string) => Array.from(text).length <= limit;
  it('収まる文章は分割しない', () => {
    expect(splitText('こんにちは', within(10))).toEqual(['こんにちは']);
  });
  it('文の切れ目で分ける', () => {
    expect(splitText('今日は晴れです。明日は雨です。', within(10))).toEqual([
      '今日は晴れです。',
      '明日は雨です。',
    ]);
  });
  it('URLの途中では分けない', () => {
    const url = 'https://example.com/path';
    expect(splitText(`${'あ'.repeat(10)}${url}`, within(30))).toEqual(['あ'.repeat(10), url]);
  });
  it('切れ目がなければ上限ちょうどで分け、内容を失わない', () => {
    const chunks = splitText('あ'.repeat(25), within(10));
    expect(chunks.map((chunk) => chunk.length)).toEqual([10, 10, 5]);
  });
  it('上限に収まらないURLはエラーにする', () => {
    expect(() => splitText('https://example.com/long', within(5))).toThrow();
  });
});

describe('他サービス向けの書き換え', () => {
  it('Xのメンションが別サービスの同名ユーザーに届かない', () => {
    expect(translateText('@user さん', x, misskey)).toBe('@user@x.com さん');
  });
  it('Blueskyのハンドルが@を失い、Xの別人へのメンションにならない', () => {
    expect(translateText('@alice.bsky.social さん', bluesky, x)).toBe('alice.bsky.social さん');
  });
  it('サーバー名付きのメンションはそのまま残す', () => {
    expect(translateText('@user@example.com', misskey, mastodon)).toBe('@user@example.com');
  });
  it('URLとメールアドレスを書き換えない', () => {
    const text = 'https://example.com/@user mail@example.com';
    expect(translateText(text, x, mastodon)).toBe(text);
  });
  it('同じサーバーの別アカウントには書き換えずに渡す', () => {
    expect(translateText('@user **太字**', misskey, { ...misskey, id: 'b' })).toBe('@user **太字**');
  });
  it('入れ子のMFMを中身だけにする', () => {
    expect(stripMfm('$[x2 $[spin.speed=1s くるくる]] **太字**')).toBe('くるくる 太字');
  });
});
