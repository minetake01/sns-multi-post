import { describe, expect, it } from 'vitest';
import { diagnose, Failure, reasonOf } from '../src/core/fault';
import { parseReport } from '../src/core/report';

const environment = { version: '0.1.0', browser: 'chrome', browserVersion: 148, source: 'x' } as const;
const reportOf = (error: unknown) => parseReport({ ...environment, ...diagnose(error).diagnosis });
const thrownBy = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Nothing was thrown');
};

describe('報告に個人情報や投稿内容を含めない', () => {
  it('エラー文に本文が引用されていても送らない', () => {
    const error = thrownBy(() => JSON.parse('秘密の本文'));
    expect((error as Error).message).toContain('秘密');
    expect(JSON.stringify(reportOf(error))).not.toContain('秘密');
  });
  it('サーバーの説明文は送らない', () => {
    const error = new Failure('rejected', '@alice は投稿できません', { status: 403 });
    const report = reportOf(error);
    expect(report).toMatchObject({ code: 'rejected', status: 403 });
    expect(JSON.stringify(report)).not.toContain('alice');
  });
  it('発生箇所は拡張機能内の位置だけにし、閲覧ページと導入ごとの識別子を除く', () => {
    const error = new Error('x');
    error.stack = [
      'upload@moz-extension://0b9c2a54-1111-4222-8333-444455556666/content-scripts/agent.js:12:345',
      'at async send (https://x.com/alice/status/1.js:1:2)',
      'at chrome-extension://abcdefghijklmnop/background.js:6:78',
    ].join('\n');
    expect(reportOf(error).frames).toEqual(['agent:12:345', 'background:6:78']);
  });
  it.each([
    ['X', { errors: [{ code: 226, message: '自動化' }] }, '226'],
    ['Misskey', { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'x' } }, 'RATE_LIMIT_EXCEEDED'],
    ['Bluesky', { error: 'InvalidRequest', message: 'x' }, 'InvalidRequest'],
    ['Mastodonの説明文', { error: 'Validation failed: Text' }, undefined],
    ['文章が入ったコード欄', { error: { code: 'alice is blocked' } }, undefined],
  ])('理由は機械用のコードだけを拾う: %s', (_, body, expected) => {
    expect(reasonOf(body)).toBe(expected);
  });
});

describe('決められた項目以外は受け付けない', () => {
  const page = { state: 'interactive', client: 'none', scripts: 9 } as const;
  const tab = { temporary: true, place: 'login', loading: true, agent: page } as const;
  const valid = reportOf(new Failure('tab-unavailable', 'x', { tabs: [tab, { ...tab, agent: 'absent' }] }));
  it.each([
    ['未定義の項目', { text: '本文' }],
    ['自由記述の理由', { reason: '本文 です' }],
    ['サーバー名', { target: 'mastodon.example' }],
    ['ページのアドレス', { frames: ['https://x.com/alice:1:2'] }],
    ['未知の種類', { code: 'alice' }],
    ['タブのアドレス', { tabs: [{ ...tab, url: 'https://x.com/alice' }] }],
    ['区分にないタブの場所', { tabs: [{ ...tab, place: '/alice' }] }],
    ['読み込んだファイルの名前', { tabs: [{ ...tab, agent: { ...page, names: ['alice.js'] } }] }],
  ])('%s', (_, extra) => {
    expect(() => parseReport({ ...valid, ...extra })).toThrow(TypeError);
  });
});
