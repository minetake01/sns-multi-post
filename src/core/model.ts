import { Failure } from './fault';

export type Service = 'x' | 'bluesky' | 'misskey' | 'mastodon';

export interface Limits {
  text: number;
  media: number;
  pollOptions: number;
  pollOptionLength: number;
  pollMinSeconds: number;
  pollMaxSeconds: number;
  nativeQuote: boolean;
}

export interface AccountId {
  service: Service;
  host: string;
  id: string;
}

export interface Account extends AccountId {
  handle: string;
  name: string;
  /** A data URL: page CSPs reject avatars hosted by other services. */
  avatar?: string;
  limits: Limits;
}

export const accountKey = ({ service, host, id }: AccountId) => `${service}:${host}:${id}`;

export type MediaKind = 'image' | 'gif' | 'video' | 'audio';
export type Sensitivity = 'adult' | 'violence' | 'other';

export interface Media {
  blob: Blob;
  kind: MediaKind;
  alt: string;
  sensitive?: Sensitivity;
}

export interface Poll {
  options: string[];
  multiple: boolean;
  /** Undefined means the poll never closes. */
  seconds?: number;
}

export type Visibility = 'public' | 'unlisted' | 'followers' | 'restricted';
export type Replier = 'following' | 'followers' | 'mentioned' | 'verified';
/** Undefined lets everyone reply; an empty list lets nobody reply. */
export type ReplyPolicy = Replier[] | undefined;
export type QuotePolicy = 'everyone' | 'followers' | 'nobody';

export interface Item {
  /** Absent when the post is only scheduled and does not exist yet. */
  sourceId?: string;
  url?: string;
  text: string;
  warning?: string;
  media: Media[];
  poll?: Poll;
  quote?: { id: string; url: string };
}

/** What the user published through a service's own composer: one post, or a thread. */
export interface Publication {
  author: AccountId;
  items: Item[];
  /** Source id of the post that the first item replies to. */
  replyTo?: string;
  visibility: Visibility;
  replies: ReplyPolicy;
  quotes: QuotePolicy;
  scheduledAt?: number;
}

export interface Ref {
  id: string;
  url: string;
}

/** The copies of one source item on one account; long items span several posts. */
export interface LinkedPost {
  head: Ref;
  tail: Ref;
}

export interface Part {
  item: number;
  text: string;
  warning?: string;
  media: Media[];
  poll?: Poll;
  quoteId?: string;
}

export interface Thread {
  parts: Part[];
  replyTo?: string;
  visibility: Exclude<Visibility, 'restricted'>;
  replies: ReplyPolicy;
  quotes: QuotePolicy;
  scheduledAt?: number;
}

export type Outcome =
  | { status: 'done'; url: string; notices: string[] }
  | { status: 'scheduled'; local: boolean; notices: string[] }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; message: string; done: Ref[] };

export interface Server {
  host: string;
  service: 'misskey' | 'mastodon';
}

export const SERVICE_NAMES: Record<Service, string> = {
  x: 'X',
  bluesky: 'Bluesky',
  misskey: 'Misskey',
  mastodon: 'Mastodon',
};

export function mediaKind(type: string): MediaKind {
  if (type === 'image/gif') return 'gif';
  const kind = type.split('/')[0];
  if (kind === 'image' || kind === 'video' || kind === 'audio') return kind;
  throw new Failure('media-type', `この種類のファイルは同時投稿できません（${type || '種類不明'}）`);
}
