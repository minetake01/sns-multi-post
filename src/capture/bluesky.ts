import { Failure } from '../core/fault';
import type { Captured, CapturedItem, CapturedMedia } from '../core/messages';
import type { Replier, Sensitivity } from '../core/model';
import { readJson, type Tap } from './network';

const RULES: Record<string, Replier> = {
  'app.bsky.feed.threadgate#mentionRule': 'mentioned',
  'app.bsky.feed.threadgate#followingRule': 'following',
  'app.bsky.feed.threadgate#followerRule': 'followers',
};
const PATHS: Record<string, string> = {
  'app.bsky.feed.post': 'post',
  'app.bsky.feed.generator': 'feed',
  'app.bsky.graph.list': 'lists',
};

export function webUrl(uri: string): string {
  const [did, collection = '', key] = uri.replace('at://', '').split('/');
  if (collection === 'app.bsky.graph.starterpack') return `https://bsky.app/starter-pack/${did}/${key}`;
  const path = PATHS[collection];
  if (!path) throw new Failure('embed-unsupported', `Blueskyの未対応の埋め込みです（${collection}）`);
  return `https://bsky.app/profile/${did}/${path}/${key}`;
}

interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: { $type: string; uri?: string }[];
}

/** Bluesky stores a shortened label in the text and the real address in a facet. */
export function expandLinks(text: string, facets: Facet[] = []): string {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  let result = '';
  let at = 0;
  for (const { index, features } of [...facets].sort((a, b) => a.index.byteStart - b.index.byteStart)) {
    const uri = features.find((feature) => feature.$type === 'app.bsky.richtext.facet#link')?.uri;
    if (!uri || index.byteStart < at) continue;
    result += decoder.decode(bytes.subarray(at, index.byteStart)) + uri;
    at = index.byteEnd;
  }
  return result + decoder.decode(bytes.subarray(at));
}

export function blueskyTaps(emit: (publication: Captured) => void): Tap[] {
  const blobs = new Map<string, Blob>();
  const uploads = new Map<string, { type: string; parts: Map<number, Blob> }>();
  // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
  const keepVideo = (job: any) => {
    const upload = uploads.get(job?.jobId);
    if (!upload || !job.blob) return;
    const parts = [...upload.parts].sort(([a], [b]) => a - b).map(([, part]) => part);
    blobs.set(job.blob.ref.$link, new Blob(parts, { type: upload.type }));
  };

  // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
  const attachments = (embed: any, sensitive?: Sensitivity): CapturedMedia[] => {
    // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
    const one = (ref: any, alt = ''): CapturedMedia => {
      const blob = blobs.get(ref.ref.$link);
      if (!blob) throw new Failure('media-unread', '添付ファイルの内容を読み取れませんでした');
      return { blob, alt, sensitive };
    };
    if (embed?.$type === 'app.bsky.embed.video') return [one(embed.video, embed.alt)];
    return (embed?.images ?? embed?.items ?? []).map((image: { image: unknown; alt: string }) =>
      one(image.image, image.alt),
    );
  };

  // biome-ignore lint/suspicious/noExplicitAny: atproto JSON
  const item = (uri: string, record: any): CapturedItem => {
    const { embed } = record;
    const media = embed?.$type === 'app.bsky.embed.recordWithMedia' ? embed.media : embed;
    const quoted: string | undefined = (embed?.record?.record ?? embed?.record)?.uri;
    let text = expandLinks(record.text, record.facets);
    const card: string | undefined = media?.external?.uri;
    if (card && !text.includes(card)) text = `${text}\n${card}`.trim();
    if (quoted && !quoted.includes('/app.bsky.feed.post/')) text = `${text}\n${webUrl(quoted)}`.trim();
    const labels: string[] = record.labels?.values?.map((label: { val: string }) => label.val) ?? [];
    const sensitive = labels.some((label) => ['porn', 'sexual', 'nudity'].includes(label))
      ? 'adult'
      : labels.includes('graphic-media')
        ? 'violence'
        : undefined;
    return {
      sourceId: uri,
      url: webUrl(uri),
      text,
      media: attachments(media, sensitive),
      quote: quoted?.includes('/app.bsky.feed.post/') ? { id: quoted, url: webUrl(quoted) } : undefined,
    };
  };

  const endpoint = (name: string) => (url: URL) => url.pathname === `/xrpc/${name}`;
  return [
    {
      matches: endpoint('com.atproto.repo.uploadBlob'),
      async observe({ body, response }) {
        const { blob } = response as { blob: { ref: { $link: string }; mimeType: string } };
        blobs.set(
          blob.ref.$link,
          new Blob([await new Response(body).arrayBuffer()], { type: blob.mimeType }),
        );
      },
    },
    {
      matches: endpoint('app.bsky.video.startUpload'),
      async observe({ body, response }) {
        const { jobId } = response as { jobId: string };
        uploads.set(jobId, { type: (await readJson(body)).mimeType, parts: new Map() });
      },
    },
    {
      matches: endpoint('app.bsky.video.uploadPart'),
      async observe({ url, body }) {
        const part = await new Response(body).blob();
        uploads
          .get(url.searchParams.get('jobId') ?? '')
          ?.parts.set(Number(url.searchParams.get('partNumber')), part);
      },
    },
    {
      matches: endpoint('app.bsky.video.finishUpload'),
      async observe({ body, response }) {
        const { completedJobId, jobStatus } = response as { completedJobId: string; jobStatus: unknown };
        const upload = uploads.get((await readJson(body)).jobId);
        if (upload) uploads.set(completedJobId, upload);
        keepVideo(jobStatus);
      },
    },
    {
      matches: endpoint('app.bsky.video.getJobStatus'),
      observe: ({ response }) => keepVideo((response as { jobStatus: unknown }).jobStatus),
    },
    {
      matches: endpoint('com.atproto.repo.applyWrites'),
      async observe({ body }) {
        const { repo, writes } = await readJson(body);
        const created = (collection: string) =>
          writes.filter(
            (write: { $type: string; collection: string }) =>
              write.$type === 'com.atproto.repo.applyWrites#create' && write.collection === collection,
          );
        const posts = created('app.bsky.feed.post');
        if (!posts.length) return;
        const allow: { $type: string }[] | undefined = created('app.bsky.feed.threadgate')[0]?.value.allow;
        const replies = allow?.map((rule) => RULES[rule.$type]).filter((rule) => rule !== undefined);
        emit({
          author: { service: 'bluesky', host: 'bsky.app', id: repo },
          items: posts.map((post: { rkey: string; value: unknown }) =>
            item(`at://${repo}/app.bsky.feed.post/${post.rkey}`, post.value),
          ),
          replyTo: posts[0].value.reply?.parent.uri,
          visibility: 'public',
          // A list has no counterpart elsewhere, so only the people mentioned remain.
          replies: allow?.length && !replies?.length ? ['mentioned'] : replies,
          quotes: created('app.bsky.feed.postgate')[0]?.value.embeddingRules?.length ? 'nobody' : 'everyone',
        });
      },
    },
  ];
}
