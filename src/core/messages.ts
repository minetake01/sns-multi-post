import type { Diagnosis, Fault, XClient } from './fault';
import type { Account, AccountId, Media, Outcome, Publication, Ref, Service, Thread } from './model';

/** An attachment as seen in the page: its bytes when they were uploaded there, or where to get them. */
export interface CapturedMedia {
  blob?: Blob;
  url?: string;
  fileId?: string;
  alt: string;
  sensitive?: Media['sensitive'];
}

export type CapturedItem = Omit<Publication['items'][number], 'media'> & { media: CapturedMedia[] };
export type Captured = Omit<Publication, 'items'> & { items: CapturedItem[] };

export interface XOperation {
  id: string;
  name: string;
  /** Variables the query declares as required but that only select response fields. */
  flags: string[];
}

export const CHANNEL = 'sns-multi-post';

export type PageMessage =
  | { channel: typeof CHANNEL; type: 'published'; publication: Captured }
  | { channel: typeof CHANNEL; type: 'capture-failed'; fault: Fault }
  | { channel: typeof CHANNEL; type: 'inspect'; id: string }
  | { channel: typeof CHANNEL; type: 'inspected'; id: string; client: XClient; scripts: string[] }
  | { channel: typeof CHANNEL; type: 'sign'; id: string; path: string; method: string }
  | { channel: typeof CHANNEL; type: 'signed'; id: string; signature: string }
  | { channel: typeof CHANNEL; type: 'signed'; id: string; fault: Fault };

/** Held shared by the page's own X requests and exclusively while another account is switched in. */
export const X_SESSION_LOCK = 'sns-multi-post:x-session';

export interface PublishResult {
  refs: Ref[];
  fault?: Fault;
}

export type AgentRequest =
  | { type: 'ping' }
  | { type: 'accounts' }
  | { type: 'publish'; account: AccountId; thread: Thread }
  | { type: 'progress'; row: ProgressRow };

export interface ProgressRow {
  batch: string;
  job: string;
  account: Account;
  state: 'running' | Outcome;
}

export type HostStatus = { accounts: Account[] } | { error: string };

export type BackgroundRequest =
  | { type: 'report'; service: Service; host: string; status: HostStatus }
  | { type: 'discover' }
  | { type: 'add-server'; host: string }
  | { type: 'remove-server'; host: string }
  | { type: 'publish'; publication: Publication; targets: string[] }
  | { type: 'capture-failed'; service: Service; diagnosis: Diagnosis }
  | { type: 'retry'; job: string }
  | { type: 'cancel'; job: string };
