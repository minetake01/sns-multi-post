import { storage } from '#imports';
import type { HostStatus } from './messages';
import type { Server, Service } from './model';

export const DEFAULT_SERVERS: Server[] = [
  { host: 'misskey.io', service: 'misskey' },
  { host: 'mastodon.social', service: 'mastodon' },
];

export const servers = storage.defineItem<Server[]>('local:servers', { fallback: DEFAULT_SERVERS });

/** Keyed by host. */
export const hostStatuses = storage.defineItem<Record<string, HostStatus>>('local:hosts', { fallback: {} });

/** Selected target account keys, keyed by the account that is posting. */
export const selections = storage.defineItem<Record<string, string[]>>('local:selections', { fallback: {} });

export async function serviceOf(host: string): Promise<Service | undefined> {
  if (host === 'x.com') return 'x';
  if (host === 'bsky.app') return 'bluesky';
  return (await servers.getValue()).find((server) => server.host === host)?.service;
}

export async function allHosts(): Promise<{ host: string; service: Service }[]> {
  return [
    { host: 'x.com', service: 'x' },
    { host: 'bsky.app', service: 'bluesky' },
    ...(await servers.getValue()),
  ];
}
