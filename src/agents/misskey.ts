import { openDB } from 'idb';
import type { CapturedMedia } from '../core/messages';
import type { Account, AccountId, Media, Ref, Thread } from '../core/model';
import { type Agent, download, NotLoggedIn, request, thumbnail } from './agent';

interface User {
  id: string;
  username: string;
  name: string | null;
  avatarUrl: string | null;
}

const VISIBILITY = { public: 'public', unlisted: 'home', followers: 'followers' } as const;

async function api<T>(endpoint: string, body: object): Promise<T> {
  const response = await request(`/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response.json();
}

/** Misskey keeps the active account in localStorage and the others in its IndexedDB store. */
async function sessions(): Promise<Map<string, { token: string; user?: User }>> {
  const found = new Map<string, { token: string; user?: User }>();
  const active = JSON.parse(localStorage.getItem('account') ?? 'null');
  if (active?.token) found.set(active.id, { token: active.token, user: active });
  // Opening a missing database would create an empty one and break Misskey.
  if ((await indexedDB.databases()).some((database) => database.name === 'keyval-store')) {
    const database = await openDB('keyval-store');
    const store = await database.get('keyval', 'pizzax::base');
    database.close();
    for (const [key, token] of Object.entries<string>(store?.accountTokens ?? {})) {
      const [host, id] = key.split('/');
      if (host === location.host && id && !found.has(id))
        found.set(id, { token, user: store.accountInfos?.[key] });
    }
  }
  return found;
}

async function tokenOf(id: string): Promise<string> {
  const session = (await sessions()).get(id);
  if (!session) throw new NotLoggedIn();
  return session.token;
}

async function upload(i: string, media: Media): Promise<string> {
  const form = new FormData();
  form.append('i', i);
  form.append('force', 'true');
  form.append('isSensitive', String(Boolean(media.sensitive)));
  if (media.alt) form.append('comment', media.alt.slice(0, 512));
  const name = media.blob instanceof File ? media.blob.name : `file.${media.blob.type.split('/')[1]}`;
  form.append('name', name);
  form.append('file', media.blob, name);
  return (await (await request('/api/drive/files/create', { method: 'POST', body: form })).json()).id;
}

export const misskey: Agent = {
  async accounts(): Promise<Account[]> {
    const found = await sessions();
    if (!found.size) throw new NotLoggedIn();
    const meta = await api<{ maxNoteTextLength: number }>('meta', { detail: false });
    return Promise.all(
      Array.from(found, async ([id, { token, user }]) => {
        const { username, name, avatarUrl } = user ?? (await api<User>('i', { i: token }));
        return {
          service: 'misskey',
          host: location.host,
          id,
          handle: username,
          name: name || username,
          avatar: await thumbnail(avatarUrl),
          limits: {
            text: meta.maxNoteTextLength,
            media: 16,
            pollOptions: 10,
            pollOptionLength: 50,
            pollMinSeconds: 1,
            pollMaxSeconds: Number.MAX_SAFE_INTEGER,
            nativeQuote: true,
          },
        } satisfies Account;
      }),
    );
  },

  async *publish({ id }: AccountId, thread: Thread): AsyncGenerator<Ref> {
    const i = await tokenOf(id);
    let replyId = thread.replyTo;
    for (const part of thread.parts) {
      const fileIds: string[] = [];
      for (const media of part.media) fileIds.push(await upload(i, media));
      const note = {
        i,
        text: part.text || null,
        cw: part.warning ?? null,
        visibility: VISIBILITY[thread.visibility],
        fileIds: fileIds.length ? fileIds : undefined,
        replyId,
        renoteId: part.quoteId,
        poll: part.poll && {
          choices: part.poll.options,
          multiple: part.poll.multiple,
          expiredAfter: part.poll.seconds === undefined ? null : part.poll.seconds * 1000,
        },
      };
      if (thread.scheduledAt !== undefined) {
        await api('notes/drafts/create', {
          ...note,
          scheduledAt: thread.scheduledAt,
          isActuallyScheduled: true,
        });
        return;
      }
      const { createdNote } = await api<{ createdNote: { id: string } }>('notes/create', note);
      yield { id: createdNote.id, url: `https://${location.host}/notes/${createdNote.id}` };
      replyId = createdNote.id;
    }
  },

  async resolveMedia(media: CapturedMedia, author: AccountId) {
    const file = await api<{ url: string; comment: string | null; isSensitive: boolean }>(
      'drive/files/show',
      {
        i: await tokenOf(author.id),
        fileId: media.fileId,
      },
    );
    return download({
      blob: media.blob,
      url: file.url,
      alt: file.comment ?? '',
      sensitive: file.isSensitive ? 'other' : undefined,
    });
  },
};
