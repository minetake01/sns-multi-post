import { Failure } from '../core/fault';
import type { Captured, CapturedMedia } from '../core/messages';
import type { Poll, Replier, Sensitivity } from '../core/model';
import { type Call, readJson, readText, type Tap } from './network';

const TWEET = /\/graphql\/[^/]+\/(CreateTweet|CreateNoteTweet|createTweetNoteTweetMutation)$/;
const SCHEDULE = /\/graphql\/[^/]+\/(CreateScheduledTweet|scheduleTweetCreateMutation)$/;
const REPLIERS: Record<string, Replier[]> = {
  Community: ['following'],
  MyNetwork: ['following'],
  ByInvitation: ['mentioned'],
  Verified: ['verified'],
};
const SENSITIVITY: Record<string, Sensitivity> = {
  adult_content: 'adult',
  graphic_violence: 'violence',
  other: 'other',
};

interface Upload {
  type: string;
  url?: string;
  segments: Map<number, Blob>;
  alt: string;
  sensitive?: Sensitivity;
}

export function xTaps(author: () => string, emit: (publication: Captured) => void): Tap[] {
  const uploads = new Map<string, Upload>();
  const polls = new Map<string, Poll>();

  const media = (ids: string[]): CapturedMedia[] =>
    ids.map((id) => {
      const upload = uploads.get(id);
      if (!upload) throw new Failure('media-unread', '添付ファイルの内容を読み取れませんでした');
      const segments = [...upload.segments].sort(([a], [b]) => a - b).map(([, blob]) => blob);
      return {
        blob: segments.length ? new Blob(segments, { type: upload.type }) : undefined,
        url: upload.url,
        alt: upload.alt,
        sensitive: upload.sensitive,
      };
    });
  const quote = (url: string | undefined) => {
    const id = url?.match(/\/status\/(\d+)/)?.[1];
    return id && url ? { id, url } : undefined;
  };

  return [
    {
      matches: (url) => /^\/i\/media\/upload2?\.json$/.test(url.pathname),
      async observe({ url, body, response }) {
        const params = new Map<string, unknown>(url.searchParams);
        if (body instanceof FormData) for (const [key, value] of body) params.set(key, value);
        else if (body)
          for (const [key, value] of new URLSearchParams(await readText(body))) params.set(key, value);
        const command = params.get('command');
        if (command === 'INIT') {
          const { media_id_string } = response as { media_id_string: string };
          uploads.set(media_id_string, {
            type: String(params.get('media_type')),
            url: params.get('source_url') as string | undefined,
            segments: new Map(),
            alt: '',
          });
        } else if (command === 'APPEND' || command === 'APPENDMULTI') {
          const index = String(params.get('segment_index') ?? params.get('segment_indexes')).split(',')[0];
          uploads
            .get(String(params.get('media_id')))
            ?.segments.set(Number(index), params.get('media') as Blob);
        }
      },
    },
    {
      matches: (url) => url.pathname.endsWith('/1.1/media/metadata/create.json'),
      async observe({ body }) {
        const data = await readJson(body);
        const upload = uploads.get(data.media_id);
        if (!upload) return;
        if (data.alt_text) upload.alt = data.alt_text.text;
        if (data.sensitive_media_warning) upload.sensitive = SENSITIVITY[data.sensitive_media_warning[0]];
      },
    },
    {
      matches: (url) => url.pathname === '/v2/cards/create.json',
      async observe({ body, response }) {
        const card = JSON.parse(new URLSearchParams(await readText(body)).get('card_data') ?? '{}');
        const options = [1, 2, 3, 4]
          .map((n) => card[`twitter:string:choice${n}_label`])
          .filter((label) => label !== undefined);
        if (options.length)
          polls.set((response as { card_uri: string }).card_uri, {
            options,
            multiple: false,
            seconds: Number(card['twitter:long:duration_minutes']) * 60,
          });
      },
    },
    {
      matches: (url, method) => method === 'POST' && TWEET.test(url.pathname),
      async observe({ body, response }: Call) {
        const { variables } = await readJson(body);
        if (variables.edit_options) return;
        // biome-ignore lint/suspicious/noExplicitAny: X's response shape differs between its two clients
        const data = (response as any).data;
        const results = (data?.create_tweet ?? data?.notetweet_create)?.tweet_results;
        const id = results?.rest_id ?? results?.result?.rest_id ?? results?.result?.tweet?.rest_id;
        // X answers a rejected post with status 200 and no id; its own composer reports that.
        if (!id) return;
        const community = variables.semantic_annotation_ids?.some(
          (annotation: { domain_id: string }) => annotation.domain_id === '31',
        );
        const mode = variables.conversation_control?.mode;
        const limited =
          community ||
          variables.exclusive_tweet_control_options ||
          variables.premium_tweet_control_options ||
          (mode !== undefined && !REPLIERS[mode]);
        emit({
          author: { service: 'x', host: 'x.com', id: author() },
          items: [
            {
              sourceId: id,
              url: `https://x.com/i/status/${id}`,
              text: variables.tweet_text,
              media: media(
                (variables.media?.media_entities ?? []).map((m: { media_id: string }) => m.media_id),
              ),
              poll: polls.get(variables.card_uri),
              quote: quote(variables.attachment_url),
            },
          ],
          replyTo: variables.reply?.in_reply_to_tweet_id,
          visibility: limited ? 'restricted' : 'public',
          replies: REPLIERS[mode],
          quotes: 'everyone',
        });
      },
    },
    {
      matches: (url, method) => method === 'POST' && SCHEDULE.test(url.pathname),
      async observe({ body, response }) {
        if (!(response as { data?: unknown }).data) return;
        const { execute_at, post_tweet_request: first } = (await readJson(body)).variables;
        emit({
          author: { service: 'x', host: 'x.com', id: author() },
          items: [first, ...(first.thread_tweets ?? [])].map((post) => ({
            text: post.status,
            media: media(post.media_ids ?? []),
            quote: quote(post.attachment_url),
          })),
          replyTo: first.in_reply_to_status_id,
          visibility: 'public',
          replies: undefined,
          quotes: 'everyone',
          scheduledAt: execute_at * 1000,
        });
      },
    },
  ];
}
