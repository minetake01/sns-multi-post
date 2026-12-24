import { applyD1Migrations, createScheduledController, type D1Migration, reset } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../index';

const EXTENSION = 'chrome-extension://abcdefghijklmnop';
const report = {
  version: '0.1.0',
  browser: 'chrome',
  browserVersion: 148,
  source: 'x',
  target: 'misskey',
  code: 'rejected',
  error: 'Error',
  frames: ['agent:1:2'],
};

const send = (body: unknown, { origin = EXTENSION, address = '192.0.2.1' } = {}) => {
  const text = JSON.stringify(body);
  return exports.default.fetch('https://receiver.test/reports', {
    method: 'POST',
    headers: { origin, 'cf-connecting-ip': address, 'content-length': String(text.length) },
    body: text,
  });
};
const rows = async (table: 'reports' | 'senders') =>
  (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, (env as unknown as { MIGRATIONS: D1Migration[] }).MIGRATIONS);
});

it('拡張機能からの報告を、送信元と結び付けずに保存する', async () => {
  expect((await send(report)).status).toBe(204);
  const [stored] = await rows('reports');
  expect(stored).toMatchObject({ source: 'x', target: 'misskey', code: 'rejected' });
  expect(stored?.received_at).toMatch(/T\d\d:00:00Z$/);
  expect(JSON.stringify([stored, await rows('senders')])).not.toContain('192.0.2.1');
});

it('使えなかったタブの状態も保存する', async () => {
  const tabs = [{ temporary: true, place: 'login', loading: false, agent: 'absent' }];
  expect((await send({ ...report, code: 'tab-unavailable', tabs })).status).toBe(204);
  expect(JSON.parse(String((await rows('reports'))[0]?.tabs))).toEqual(tabs);
});

describe('保存しない報告', () => {
  it('タブの状態に決められた項目以外を含むもの', async () => {
    const tabs = [
      { temporary: true, place: 'login', loading: false, agent: 'absent', url: 'https://x.com/a' },
    ];
    expect((await send({ ...report, tabs })).status).toBe(400);
    expect(await rows('reports')).toEqual([]);
  });
  it('Webサイトからの送信', async () => {
    expect((await send(report, { origin: 'https://site.example' })).status).toBe(403);
    expect(await rows('reports')).toEqual([]);
  });
  it('決められた項目以外を含むもの', async () => {
    expect((await send({ ...report, text: '本文' })).status).toBe(400);
    expect(await rows('reports')).toEqual([]);
  });
  it('大きすぎるもの', async () => {
    expect((await send({ ...report, text: 'x'.repeat(5000) })).status).toBe(413);
  });
});

it('同じ送信元からは、失敗したSNSごとに1時間1件だけ保存する', async () => {
  const statuses = [];
  for (const [target, address] of [
    ['misskey', '192.0.2.1'],
    ['misskey', '192.0.2.1'],
    ['bluesky', '192.0.2.1'],
    ['misskey', '192.0.2.2'],
  ])
    statuses.push((await send({ ...report, target }, { address })).status);
  expect(statuses).toEqual([204, 429, 204, 204]);
  expect(await rows('reports')).toHaveLength(3);
});

it('過ぎた時間の送信元だけを忘れ、報告は残す', async () => {
  await send(report);
  await env.DB.prepare("INSERT INTO senders VALUES ('old', '2020-01-01T00:00:00Z')").run();
  await worker.scheduled(createScheduledController(), env);
  const senders = await rows('senders');
  expect(senders).toHaveLength(1);
  expect(senders[0]?.id).not.toBe('old');
  expect(await rows('reports')).toHaveLength(1);
});
