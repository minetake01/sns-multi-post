import type { Captured } from '../core/messages';
import type { QuotePolicy, Visibility } from '../core/model';
import { readJson, type Tap } from './network';

const VISIBILITY: Record<string, Visibility> = {
  public: 'public',
  unlisted: 'unlisted',
  private: 'followers',
  direct: 'restricted',
};
const QUOTES: Record<string, QuotePolicy> = { followers: 'followers', nobody: 'nobody' };

export function mastodonTaps(emit: (publication: Captured) => void): Tap[] {
  const blobs = new Map<string, Blob>();
  const host = location.host;
  const post = (path: string) => (url: URL, method: string) =>
    method === 'POST' && url.host === host && url.pathname === path;
  return [
    {
      matches: post('/api/v2/media'),
      observe({ body, response }) {
        if (body instanceof FormData) blobs.set((response as { id: string }).id, body.get('file') as Blob);
      },
    },
    {
      matches: post('/api/v1/statuses'),
      async observe({ body, response }) {
        const request = await readJson(body);
        // biome-ignore lint/suspicious/noExplicitAny: Mastodon API entity
        const status = response as any;
        const scheduled = Boolean(status.scheduled_at);
        const me =
          status.account?.id ??
          JSON.parse(document.getElementById('initial-state')?.textContent ?? '{}').meta?.me;
        const quoted = status.quote?.quoted_status;
        emit({
          author: { service: 'mastodon', host, id: me },
          items: [
            {
              sourceId: scheduled ? undefined : status.id,
              url: status.url,
              text: request.status ?? '',
              warning: request.spoiler_text || undefined,
              media: status.media_attachments.map(
                (media: { id: string; url: string; description: string | null }) => ({
                  blob: blobs.get(media.id),
                  url: media.url,
                  alt: media.description ?? '',
                  sensitive: request.sensitive ? 'other' : undefined,
                }),
              ),
              poll: request.poll
                ? {
                    options: request.poll.options.filter(Boolean),
                    multiple: Boolean(request.poll.multiple),
                    seconds: Number(request.poll.expires_in),
                  }
                : undefined,
              quote: quoted && { id: quoted.id, url: quoted.url },
            },
          ],
          replyTo: request.in_reply_to_id ?? undefined,
          visibility: VISIBILITY[request.visibility ?? 'public'] ?? 'restricted',
          replies: undefined,
          quotes: QUOTES[request.quote_approval_policy] ?? 'everyone',
          scheduledAt: scheduled ? Date.parse(status.scheduled_at) : undefined,
        });
      },
    },
  ];
}
