import { Failure } from '../core/fault';
import type { Captured } from '../core/messages';
import type { Poll, Visibility } from '../core/model';
import { type Call, readJson, type Tap } from './network';

const VISIBILITY: Record<string, Visibility> = {
  public: 'public',
  home: 'unlisted',
  followers: 'followers',
  specified: 'restricted',
};

export function misskeyTaps(emit: (publication: Captured) => void): Tap[] {
  const blobs = new Map<string, Blob>();
  const host = location.host;

  async function publish({ body, response }: Call) {
    const request = await readJson(body);
    if (request.scheduledAt && request.isActuallyScheduled === false) return;
    const files: string[] = request.fileIds ?? [];
    const poll = request.poll?.choices.length ? request.poll : undefined;
    // A renote without any content is a share, not a post.
    if (!request.text && !request.cw && !files.length && !poll) return;
    // biome-ignore lint/suspicious/noExplicitAny: Misskey forks extend these entities
    const result = response as any;
    const note = result?.createdNote;
    const current = JSON.parse(localStorage.getItem('account') ?? 'null');
    const id =
      note?.userId ??
      (result?.createdDraft ?? result?.updatedDraft)?.userId ??
      (current?.token === request.i ? current?.id : undefined);
    if (!id) throw new Failure('author-unknown', 'どのアカウントの投稿か判別できませんでした');
    emit({
      author: { service: 'misskey', host, id },
      items: [
        {
          sourceId: note?.id,
          url: note && `https://${host}/notes/${note.id}`,
          text: [request.text, request.hashtag].filter(Boolean).join(' '),
          warning: request.cw || undefined,
          media: files.map((fileId) => ({ fileId, blob: blobs.get(fileId), alt: '' })),
          poll: poll && toPoll(poll),
          quote: request.renoteId && {
            id: request.renoteId,
            url: `https://${host}/notes/${request.renoteId}`,
          },
        },
      ],
      replyTo: request.replyId ?? undefined,
      visibility: request.localOnly
        ? 'restricted'
        : (VISIBILITY[request.visibility ?? 'public'] ?? 'restricted'),
      replies: undefined,
      quotes: 'everyone',
      scheduledAt: request.scheduledAt ?? undefined,
    });
  }

  const post = (pattern: RegExp) => (url: URL, method: string) =>
    method === 'POST' && url.host === host && pattern.test(url.pathname);
  return [
    {
      matches: post(/^\/api\/drive\/files\/create$/),
      observe({ body, response }) {
        if (body instanceof FormData) blobs.set((response as { id: string }).id, body.get('file') as Blob);
      },
    },
    { matches: post(/^\/api\/notes\/create$/), observe: publish },
    {
      matches: post(/^\/api\/notes\/drafts\/(create|update)$/),
      async observe(call) {
        const { isActuallyScheduled } = await readJson(call.body);
        if (isActuallyScheduled) await publish(call);
      },
    },
  ];
}

function toPoll(poll: {
  choices: string[];
  multiple?: boolean;
  expiresAt?: number | null;
  expiredAfter?: number | null;
}): Poll {
  const remaining = poll.expiredAfter ?? (poll.expiresAt ? poll.expiresAt - Date.now() : undefined);
  return {
    options: poll.choices,
    multiple: poll.multiple ?? false,
    seconds: remaining === undefined ? undefined : Math.round(remaining / 1000),
  };
}
