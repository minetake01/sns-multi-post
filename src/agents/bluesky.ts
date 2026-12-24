import { webUrl } from '../capture/bluesky';
import { Failure } from '../core/fault';
import type { Account, AccountId, Media, Part, Ref, Replier, Thread } from '../core/model';
import { findUrls } from '../core/text';
import { type Agent, download, fitImage, NotLoggedIn, request, sleep, thumbnail, videoSize } from './agent';
import { exclusively } from './lock';

interface Session {
  did: string;
  handle: string;
  service: string;
  pdsUrl?: string;
  accessJwt?: string;
  refreshJwt?: string;
}
interface StrongRef {
  uri: string;
  cid: string;
}
type Json = Record<string, unknown>;

const STORAGE = 'BSKY_STORAGE';
const VIDEO = 'https://video.bsky.app/xrpc/';
const RULES: Partial<Record<Replier, string>> = {
  mentioned: 'app.bsky.feed.threadgate#mentionRule',
  following: 'app.bsky.feed.threadgate#followingRule',
  followers: 'app.bsky.feed.threadgate#followerRule',
};
const LABELS = { adult: 'porn', violence: 'graphic-media', other: 'graphic-media' } as const;

const storage = () => JSON.parse(localStorage.getItem(STORAGE) ?? 'null');
const stored = (): Session[] =>
  (storage()?.session.accounts ?? []).filter((account: Session) => account.refreshJwt);

function expired(jwt: string | undefined): boolean {
  if (!jwt) return true;
  const payload = JSON.parse(atob((jwt.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')));
  return payload.exp * 1000 < Date.now() + 60_000;
}

async function openSession(did: string): Promise<Session & { pds: string }> {
  const find = () => stored().find((account) => account.did === did);
  // Refresh tokens rotate, so two refreshes must not run side by side.
  const session = await exclusively(`sns-multi-post:${did}`, async () => {
    const current = find();
    if (!current) throw new NotLoggedIn();
    if (!expired(current.accessJwt)) return current;
    const response = await request(new URL('/xrpc/com.atproto.server.refreshSession', current.service), {
      method: 'POST',
      headers: { authorization: `Bearer ${current.refreshJwt}` },
    });
    const { accessJwt, refreshJwt } = await response.json();
    // Hands the rotated tokens to Bluesky's own tabs, which would be logged out otherwise.
    const state = storage();
    state.session.accounts = state.session.accounts.map((account: Session) =>
      account.did === did ? { ...account, accessJwt, refreshJwt } : account,
    );
    localStorage.setItem(STORAGE, JSON.stringify(state));
    const channel = new BroadcastChannel('BSKY_BROADCAST_CHANNEL');
    channel.postMessage({ event: { type: 'BSKY_UPDATE', key: 'session' } });
    channel.close();
    return { ...current, accessJwt, refreshJwt };
  });
  return { ...session, pds: session.pdsUrl ?? session.service };
}

const TID = '234567abcdefghijklmnopqrstuvwxyz';
let lastTid = 0;
function nextTid(): string {
  lastTid = Math.max(Date.now() * 1000, lastTid + 1);
  let value = (BigInt(lastTid) << 10n) | BigInt(Math.floor(Math.random() * 1024));
  let id = '';
  for (let i = 0; i < 13; i++, value >>= 5n) id = TID[Number(value & 31n)] + id;
  return id;
}

class Client {
  constructor(private session: Session & { pds: string }) {}

  static async open(did: string) {
    return new Client(await openSession(did));
  }

  private get headers() {
    return { authorization: `Bearer ${this.session.accessJwt}` };
  }

  // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
  async get(name: string, params: Record<string, string>): Promise<any> {
    const url = new URL(`/xrpc/${name}`, this.session.pds);
    url.search = new URLSearchParams(params).toString();
    return (await request(url, { headers: this.headers })).json();
  }

  // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
  async post(name: string, body: Json | Blob): Promise<any> {
    const binary = body instanceof Blob;
    const response = await request(new URL(`/xrpc/${name}`, this.session.pds), {
      method: 'POST',
      headers: { ...this.headers, 'content-type': binary ? body.type : 'application/json' },
      body: binary ? body : JSON.stringify(body),
    });
    return response.json();
  }

  async record(uri: string): Promise<StrongRef & { value: { reply?: { root: StrongRef } } }> {
    const [repo = '', collection = '', rkey = ''] = uri.replace('at://', '').split('/');
    return this.get('com.atproto.repo.getRecord', { repo, collection, rkey });
  }

  async uploadImage(blob: Blob, maxBytes: number) {
    const image = await fitImage(blob, maxBytes, 4000);
    const { blob: ref } = await this.post('com.atproto.repo.uploadBlob', image.blob);
    return { ref, aspectRatio: { width: image.width, height: image.height } };
  }

  async uploadVideo(blob: Blob): Promise<unknown> {
    const { token } = await this.get('com.atproto.server.getServiceAuth', {
      aud: `did:web:${new URL(this.session.pds).host}`,
      lxm: 'com.atproto.repo.uploadBlob',
      exp: String(Math.floor(Date.now() / 1000) + 1800),
    });
    const url = new URL(`${VIDEO}app.bsky.video.uploadVideo`);
    const extension = blob.type.split('/')[1];
    url.search = new URLSearchParams({
      did: this.session.did,
      name: `${crypto.randomUUID()}.${extension}`,
    }).toString();
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': blob.type },
      body: blob,
    });
    // The service answers 409 with the finished job when it already has this video.
    if (!response.ok && response.status !== 409)
      throw new Failure('media-upload', `Blueskyに動画を送信できませんでした（${response.status}）`, {
        status: response.status,
      });
    const uploaded = await response.json();
    const jobId: string = (uploaded.jobStatus ?? uploaded).jobId;
    for (;;) {
      const { jobStatus } = await (
        await request(`${VIDEO}app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`)
      ).json();
      if (jobStatus.blob) return jobStatus.blob;
      if (jobStatus.state === 'JOB_STATE_FAILED')
        throw new Failure(
          'media-processing',
          `Blueskyが動画を処理できませんでした ${jobStatus.error ?? ''}`.trim(),
        );
      await sleep(1500);
    }
  }

  async facets(text: string): Promise<Json[]> {
    const bytes = (value: string) => new TextEncoder().encode(value).length;
    const facet = (start: number, value: string, feature: Json): Json => ({
      index: { byteStart: bytes(text.slice(0, start)), byteEnd: bytes(text.slice(0, start) + value) },
      features: [feature],
    });
    const urls = findUrls(text);
    const free = (at: number) => !urls.some((url) => at >= url.start && at < url.end);
    const facets = urls.map(({ start, url }) =>
      facet(start, url, { $type: 'app.bsky.richtext.facet#link', uri: url }),
    );
    for (const match of text.matchAll(
      /(?<![\p{L}\p{N}_&])[#＃]([\p{L}\p{N}\p{M}_ー]*[\p{L}_][\p{L}\p{N}\p{M}_ー]*)/gu,
    ))
      if (free(match.index))
        facets.push(facet(match.index, match[0], { $type: 'app.bsky.richtext.facet#tag', tag: match[1] }));
    for (const match of text.matchAll(/(?<![\w@.])@((?:[a-z\d-]+\.)+[a-z]{2,})(?![\w@])/gi)) {
      if (!free(match.index)) continue;
      const did = await this.get('com.atproto.identity.resolveHandle', { handle: match[1] ?? '' }).then(
        (found) => found.did,
        () => undefined,
      );
      if (did) facets.push(facet(match.index, match[0], { $type: 'app.bsky.richtext.facet#mention', did }));
    }
    return facets;
  }

  async attachments(media: Media[]): Promise<Json | undefined> {
    const [first] = media;
    if (!first) return undefined;
    if (first.kind !== 'image') {
      const size = await videoSize(first.blob);
      return {
        $type: 'app.bsky.embed.video',
        video: await this.uploadVideo(first.blob),
        alt: first.alt || undefined,
        aspectRatio: size && { width: size.width, height: size.height },
        presentation: first.kind === 'gif' ? 'gif' : 'default',
      };
    }
    const images = await Promise.all(
      media.map(async ({ blob, alt }) => {
        const { ref, aspectRatio } = await this.uploadImage(blob, 2_000_000);
        return { image: ref, alt, aspectRatio };
      }),
    );
    if (images.length <= 4) return { $type: 'app.bsky.embed.images', images };
    return {
      $type: 'app.bsky.embed.gallery',
      items: images.map((image) => ({ $type: 'app.bsky.embed.gallery#image', ...image })),
    };
  }

  /** Undefined when the page offers no preview; the link in the text still works. */
  async linkCard(text: string): Promise<Json | undefined> {
    const uri = findUrls(text)[0]?.url;
    if (!uri) return undefined;
    try {
      const meta = await (
        await request(`https://cardyb.bsky.app/v1/extract?url=${encodeURIComponent(uri)}`)
      ).json();
      if (meta.error || !meta.title) return undefined;
      const thumb = meta.image
        ? (await this.uploadImage(await (await request(meta.image)).blob(), 1_000_000)).ref
        : undefined;
      return {
        $type: 'app.bsky.embed.external',
        external: { uri, title: meta.title, description: meta.description ?? '', thumb },
      };
    } catch {
      return undefined;
    }
  }

  async embed(part: Part): Promise<Json | undefined> {
    const media =
      (await this.attachments(part.media)) ?? (part.quoteId ? undefined : await this.linkCard(part.text));
    if (!part.quoteId) return media;
    const { uri, cid } = await this.record(part.quoteId);
    const record = { $type: 'app.bsky.embed.record', record: { uri, cid } };
    return media ? { $type: 'app.bsky.embed.recordWithMedia', record, media } : record;
  }
}

export const bluesky: Agent = {
  async accounts(): Promise<Account[]> {
    const sessions = stored();
    if (!sessions.length) throw new NotLoggedIn();
    const query = sessions.map(({ did }) => `actors=${encodeURIComponent(did)}`).join('&');
    const { profiles } = await (
      await request(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles?${query}`)
    ).json();
    return Promise.all(
      sessions.map(async ({ did, handle }) => {
        const profile = profiles.find((candidate: { did: string }) => candidate.did === did);
        return {
          service: 'bluesky',
          host: 'bsky.app',
          id: did,
          handle,
          name: profile?.displayName || handle,
          avatar: await thumbnail(profile?.avatar),
          limits: {
            text: 300,
            media: 10,
            // Bluesky has announced no record format for polls yet.
            pollOptions: 0,
            pollOptionLength: 0,
            pollMinSeconds: 0,
            pollMaxSeconds: 0,
            nativeQuote: true,
          },
        } satisfies Account;
      }),
    );
  },

  async *publish({ id: did }: AccountId, thread: Thread): AsyncGenerator<Ref> {
    let parent: StrongRef | undefined;
    let root: StrongRef | undefined;
    if (thread.replyTo) {
      const { uri, cid, value } = await (await Client.open(did)).record(thread.replyTo);
      parent = { uri, cid };
      root = value.reply?.root ?? parent;
    }
    const langs: string[] = (storage()?.languagePrefs?.postLanguage || navigator.language.split('-')[0])
      .split(',')
      .slice(0, 3);
    for (const part of thread.parts) {
      const client = await Client.open(did);
      const createdAt = new Date().toISOString();
      const rkey = nextTid();
      const post = `at://${did}/app.bsky.feed.post/${rkey}`;
      const create = (collection: string, value: Json) => ({
        $type: 'com.atproto.repo.applyWrites#create',
        collection,
        rkey,
        value: { $type: collection, createdAt, ...value },
      });
      const sensitive = part.media.find((media) => media.sensitive)?.sensitive;
      const writes = [
        create('app.bsky.feed.post', {
          text: part.text,
          facets: await client.facets(part.text),
          embed: await client.embed(part),
          langs,
          reply: parent && { root, parent },
          labels: sensitive && {
            $type: 'com.atproto.label.defs#selfLabels',
            values: [{ val: LABELS[sensitive] }],
          },
        }),
      ];
      if (!parent && thread.replies)
        writes.push(
          create('app.bsky.feed.threadgate', {
            post,
            allow: thread.replies.flatMap((replier) => (RULES[replier] ? [{ $type: RULES[replier] }] : [])),
          }),
        );
      if (thread.quotes !== 'everyone')
        writes.push(
          create('app.bsky.feed.postgate', {
            post,
            embeddingRules: [{ $type: 'app.bsky.feed.postgate#disableRule' }],
          }),
        );
      const { results } = await client.post('com.atproto.repo.applyWrites', {
        repo: did,
        writes,
        validate: true,
      });
      const ref: StrongRef = { uri: results[0].uri, cid: results[0].cid };
      yield { id: ref.uri, url: webUrl(ref.uri) };
      parent = ref;
      root ??= ref;
    }
  },

  resolveMedia: download,
};
