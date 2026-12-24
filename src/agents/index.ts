import type { AccountId, Service } from '../core/model';
import type { Agent } from './agent';
import { bluesky } from './bluesky';
import { mastodon } from './mastodon';
import { misskey } from './misskey';
import { x } from './x';

export const agents: Record<Service, Agent> = { x, bluesky, misskey, mastodon };

/** The account the page is showing right now. */
export function activeAccount(service: Service): AccountId | undefined {
  const read = (): string | undefined => {
    switch (service) {
      case 'x':
        return decodeURIComponent(document.cookie).match(/(?:^|; )twid="?u=(\d+)/)?.[1];
      case 'bluesky':
        return JSON.parse(localStorage.getItem('BSKY_STORAGE') ?? 'null')?.session.currentAccount?.did;
      case 'misskey':
        return JSON.parse(localStorage.getItem('account') ?? 'null')?.id;
      case 'mastodon':
        return JSON.parse(document.getElementById('initial-state')?.textContent ?? '{}').meta?.me;
    }
  };
  const id = read();
  return id === undefined ? undefined : { service, host: location.host, id };
}
