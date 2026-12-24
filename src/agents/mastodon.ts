import { Failure } from '../core/fault';
import type { Account, AccountId, Media, Ref, Thread } from '../core/model';
import { type Agent, download, NotLoggedIn, request, sleep, thumbnail } from './agent';

interface State {
  meta: { me?: string; access_token?: string };
  accounts: Record<string, { username: string; display_name: string; avatar: string }>;
}

const VISIBILITY = { public: 'public', unlisted: 'unlisted', followers: 'private' } as const;
const QUOTES = { everyone: 'public', followers: 'followers', nobody: 'nobody' } as const;
/** Mastodon 4.5, the first release whose clients may create quotes. */
const QUOTE_API_VERSION = 7;

/** The web app's page carries the token it uses for its own API calls. */
async function session() {
  const element =
    document.getElementById('initial-state') ??
    new DOMParser()
      .parseFromString(await (await request('/')).text(), 'text/html')
      .getElementById('initial-state');
  const state: State | undefined = element?.textContent ? JSON.parse(element.textContent) : undefined;
  const me = state?.meta.me;
  const account = me && state?.accounts[me];
  if (!me || !account || !state?.meta.access_token) throw new NotLoggedIn();
  return { id: me, account, headers: { authorization: `Bearer ${state.meta.access_token}` } };
}

async function upload(headers: Record<string, string>, media: Media): Promise<string> {
  const body = new FormData();
  const name = media.blob instanceof File ? media.blob.name : `file.${media.blob.type.split('/')[1]}`;
  body.append('file', media.blob, name);
  if (media.alt) body.append('description', media.alt.slice(0, 1500));
  let response = await request('/api/v2/media', { method: 'POST', headers, body });
  const { id } = await response.json();
  // 202 and 206 mean the server is still processing the file.
  while (response.status !== 200) {
    await sleep(1500);
    response = await request(`/api/v1/media/${id}`, { headers });
  }
  return id;
}

export const mastodon: Agent = {
  async accounts(): Promise<Account[]> {
    const { id, account } = await session();
    const { configuration, api_versions } = await (await request('/api/v2/instance')).json();
    return [
      {
        service: 'mastodon',
        host: location.host,
        id,
        handle: account.username,
        name: account.display_name || account.username,
        avatar: await thumbnail(account.avatar),
        limits: {
          text: configuration.statuses.max_characters,
          media: configuration.statuses.max_media_attachments,
          pollOptions: configuration.polls.max_options,
          pollOptionLength: configuration.polls.max_characters_per_option,
          pollMinSeconds: configuration.polls.min_expiration,
          pollMaxSeconds: configuration.polls.max_expiration,
          nativeQuote: (api_versions?.mastodon ?? 0) >= QUOTE_API_VERSION,
        },
      },
    ];
  },

  async *publish({ id }: AccountId, thread: Thread): AsyncGenerator<Ref> {
    const current = await session();
    if (current.id !== id) throw new Failure('not-logged-in', '選択したアカウントからログアウトしています');
    const { headers } = current;
    let parent = thread.replyTo;
    for (const part of thread.parts) {
      const media: string[] = [];
      for (const item of part.media) media.push(await upload(headers, item));
      const response = await request('/api/v1/statuses', {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          status: part.text,
          spoiler_text: part.warning,
          sensitive: Boolean(part.warning) || part.media.some((item) => item.sensitive),
          visibility: VISIBILITY[thread.visibility],
          media_ids: media,
          in_reply_to_id: parent,
          quoted_status_id: part.quoteId,
          quote_approval_policy: thread.visibility === 'followers' ? 'nobody' : QUOTES[thread.quotes],
          poll: part.poll && {
            options: part.poll.options,
            multiple: part.poll.multiple,
            expires_in: part.poll.seconds,
          },
          scheduled_at: thread.scheduledAt && new Date(thread.scheduledAt).toISOString(),
        }),
      });
      if (thread.scheduledAt !== undefined) return;
      const status = await response.json();
      yield { id: status.id, url: status.url };
      parent = status.id;
    }
  },

  resolveMedia: download,
};
