import { describe, expect, it } from 'vitest';
import { networkOf, senderId } from '../worker/sender';

describe('同じ回線からの報告をまとめて数える', () => {
  it('IPv6は同じ/64なら同じ送信元とみなす', () => {
    const network = networkOf('2001:db8:0:1::1');
    expect(networkOf('2001:0db8:0:1:ffff:ffff:ffff:ffff')).toBe(network);
    expect(networkOf('2001:db8:0:2::1')).not.toBe(network);
    expect(networkOf('2001:db8::1')).toBe(networkOf('2001:db8:0:0:5::'));
  });
  it('IPv4はアドレスごとに分ける', () => {
    expect(networkOf('192.0.2.1')).not.toBe(networkOf('192.0.2.2'));
  });
});

it('時間かSNSが違えば別の枠になり、結び付けられない', async () => {
  const ids = await Promise.all([
    senderId('key', '192.0.2.1', '2026-12-24T09:00:00Z', 'x'),
    senderId('key', '192.0.2.1', '2026-12-24T10:00:00Z', 'x'),
    senderId('key', '192.0.2.1', '2026-12-24T09:00:00Z', 'misskey'),
    senderId('other', '192.0.2.1', '2026-12-24T09:00:00Z', 'x'),
  ]);
  expect(new Set(ids).size).toBe(4);
});
