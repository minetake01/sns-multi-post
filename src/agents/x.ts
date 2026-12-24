import { Failure, reasonOf } from '../core/fault';
import { CHANNEL, type PageMessage, X_SESSION_LOCK, type XOperation } from '../core/messages';
import type { Account, AccountId, Media, Part, Poll, Ref, ReplyPolicy, Thread } from '../core/model';
import { type Agent, download, fitImage, NotLoggedIn, request, sleep, thumbnail, videoSize } from './agent';
import { acquire, exclusively } from './lock';

// X's web client ships this token to everyone; the cookies identify the user.
const BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const API = 'https://api.x.com/1.1';
const UPLOAD = 'https://upload.x.com/i/media/upload.json';
const SEGMENT = 4 * 1024 * 1024;

const CREATE: XOperation = {
  id: 'YXGbXa3S51HkZ2icHEo4yQ',
  name: 'CreateTweet',
  flags: [
    'xclientsfeaturesappviewerisloggedin',
    'replydownvoteenabled',
    'xclientsfeaturestweetcomponentspostctapostctafetchenabled',
    'xclientsfeaturestweetcomponentsgrokanalyzepost',
    'xclientsfeaturestranslationgroktranslatedpostenabled',
    'xclientsfeaturestranslationnoteautotranslationenabled',
    'brandpartnerlabelenabled',
    'brandpartnerreviewenabled',
    'xclientsfeaturestweetcomponentsmediavideochaptersfetchenabled',
    'brandpartnertaggingenabled',
    'composerv2enabled',
    'xclientsfeaturestweetliveeventpostcontextliveeventpostcontextenabled',
    'xclientsfeaturestweetsportspostcontextenabled',
  ].map((name) => `__relay_internal__pv__${name}relayprovider`),
};
const SCHEDULE: XOperation = { id: 'WYmx_k89bRD1pZRzneOtHA', name: 'scheduleTweetCreateMutation', flags: [] };

const cookie = (name: string) => document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1];
const viewer = () => decodeURIComponent(cookie('twid') ?? '').match(/u=(\d+)/)?.[1];

function call(url: string | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('authorization', BEARER);
  headers.set('x-csrf-token', cookie('ct0') ?? '');
  headers.set('x-twitter-auth-type', 'OAuth2Session');
  headers.set('x-twitter-active-user', 'yes');
  return request(url, { ...init, headers, credentials: 'include' });
}

const form = (values: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString(),
});

type Answer = Extract<PageMessage, { type: 'signed' | 'inspected' }>;
type Question = { type: 'sign'; path: string; method: string } | { type: 'inspect' };

/** Undefined when the page's half of the extension does not answer in time. */
function askPage<T extends Answer['type']>(
  question: Question,
  answer: T,
  timeout: number,
): Promise<Extract<Answer, { type: T }> | undefined> {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (data?: Extract<Answer, { type: T }>) => {
      clearTimeout(timer);
      window.removeEventListener('message', listen);
      resolve(data);
    };
    const timer = setTimeout(() => finish(), timeout);
    const listen = ({ data }: MessageEvent<PageMessage>) => {
      if (data?.channel === CHANNEL && data.type === answer && 'id' in data && data.id === id)
        finish(data as Extract<Answer, { type: T }>);
    };
    window.addEventListener('message', listen);
    const message: PageMessage = { channel: CHANNEL, id, ...question };
    window.postMessage(message, location.origin);
  });
}

async function sign(path: string): Promise<string> {
  const answer = await askPage({ type: 'sign', path, method: 'POST' }, 'signed', 15_000);
  if (!answer) throw new Failure('signer-timeout', 'Xの画面から署名を受け取れませんでした');
  if ('signature' in answer) return answer.signature;
  const { message, diagnosis } = answer.fault;
  throw new Failure(diagnosis.code, message, diagnosis);
}

export const inspectPage = () => askPage({ type: 'inspect' }, 'inspected', 2000);

/** Prefers the operation in the client X is serving now over the one known at release. */
async function current(known: XOperation): Promise<XOperation> {
  const page = await inspectPage();
  const scripts = (page?.scripts ?? []).filter((name) => /\/x-web\/assets\/[\w-]+\.js$/.test(name));
  const pattern = new RegExp(
    `params:\\{id:\`([\\w-]+)\`,metadata:\\{\\},name:\`${known.name}\`,operationKind:\`mutation\`,text:null(?:,providedVariables:\\{([^}]*)\\})?`,
  );
  const sources = await Promise.all(
    scripts.map((url) => fetch(url, { cache: 'force-cache' }).then((response) => response.text())),
  );
  for (const source of sources) {
    const match = source.match(pattern);
    if (match?.[1])
      return { id: match[1], name: known.name, flags: match[2]?.match(/__relay_internal__pv__\w+/g) ?? [] };
  }
  return known;
}

// biome-ignore lint/suspicious/noExplicitAny: GraphQL result
async function mutate(operation: XOperation, variables: object): Promise<any> {
  const path = `/i/api/graphql/${operation.id}/${operation.name}`;
  const response = await call(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-transaction-id': await sign(path) },
    body: JSON.stringify({
      queryId: operation.id,
      variables: { ...Object.fromEntries(operation.flags.map((flag) => [flag, false])), ...variables },
    }),
  });
  const answer = await response.json();
  return {
    data: answer.data,
    // X reports a refused post with status 200.
    refusal: (fallback: string) =>
      new Failure('rejected', answer.errors?.[0]?.message ?? fallback, {
        status: response.status,
        reason: reasonOf(answer),
      }),
  };
}

async function upload(media: Media): Promise<string> {
  const blob = media.kind === 'image' ? (await fitImage(media.blob, 5_242_880, 4096)).blob : media.blob;
  const category = { image: 'tweet_image', gif: 'tweet_gif', video: 'amplify_video', audio: '' }[media.kind];
  const command = (params: Record<string, string>) => `${UPLOAD}?${new URLSearchParams(params)}`;
  const init: Record<string, string> = {
    command: 'INIT',
    media_category: category,
    media_type: blob.type,
    total_bytes: String(blob.size),
  };
  const size = media.kind === 'video' ? await videoSize(blob) : undefined;
  if (size) init.video_duration_ms = String(Math.round(size.seconds * 1000));
  const { media_id_string: id } = await (await call(command(init), { method: 'POST' })).json();
  for (let at = 0, index = 0; at < blob.size; at += SEGMENT, index++) {
    const body = new FormData();
    body.append('media', blob.slice(at, at + SEGMENT));
    await call(command({ command: 'APPEND', media_id: id, segment_index: String(index) }), {
      method: 'POST',
      body,
    });
  }
  let { processing_info: info } = await (
    await call(command({ command: 'FINALIZE', media_id: id }), { method: 'POST' })
  ).json();
  while (info && info.state !== 'succeeded') {
    if (info.state === 'failed')
      throw new Failure(
        'media-processing',
        `Xがファイルを処理できませんでした ${info.error?.message ?? ''}`.trim(),
      );
    await sleep((info.check_after_secs ?? 1) * 1000);
    ({ processing_info: info } = await (await call(command({ command: 'STATUS', media_id: id }))).json());
  }
  if (media.alt || media.sensitive)
    await call(`${API}/media/metadata/create.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        media_id: id,
        alt_text: media.alt ? { text: media.alt.slice(0, 1000) } : undefined,
        sensitive_media_warning: media.sensitive && [
          { adult: 'adult_content', violence: 'graphic_violence', other: 'other' }[media.sensitive],
        ],
      }),
    });
  return id;
}

async function createPoll(poll: Poll): Promise<string> {
  const card: Record<string, string | number> = {
    'twitter:card': `poll${poll.options.length}choice_text_only`,
    'twitter:api:api:endpoint': '1',
    'twitter:long:duration_minutes': Math.round((poll.seconds ?? 0) / 60),
  };
  for (const [i, option] of poll.options.entries()) card[`twitter:string:choice${i + 1}_label`] = option;
  const result = await (
    await call('https://caps.x.com/v2/cards/create.json', form({ card_data: JSON.stringify(card) }))
  ).json();
  if (!result.card_uri) throw new Failure('poll', 'Xの投票を作れませんでした');
  return result.card_uri;
}

async function switchTo(id: string) {
  await call(`${API}/account/multi/switch.json`, form({ user_id: id }));
  if (viewer() !== id) throw new Failure('account-switch', 'Xのアカウントを切り替えられませんでした');
}

/** Remembers the user's account while another one is switched in, in case the tab closes meanwhile. */
const ORIGINAL = 'sns-multi-post:original';

async function switchBack() {
  const original = localStorage.getItem(ORIGINAL);
  if (!original) return;
  if (viewer() !== original) await switchTo(original);
  localStorage.removeItem(ORIGINAL);
}

/** Finishes a switch that an earlier page could not undo. Returns whether the page shows a stale account. */
export async function restoreAccount(): Promise<boolean> {
  const shown = viewer();
  await exclusively(X_SESSION_LOCK, switchBack);
  return viewer() !== shown;
}

/**
 * X uploads and polls belong to the active account, so posting as another one needs X's own account
 * switch. The page's requests wait on this lock until the user's account is back.
 */
async function* asAccount(id: string, work: () => AsyncGenerator<Ref>): AsyncGenerator<Ref> {
  const release = await acquire(X_SESSION_LOCK);
  try {
    await switchBack();
    const original = viewer();
    if (!original) throw new NotLoggedIn();
    if (original !== id) {
      localStorage.setItem(ORIGINAL, original);
      await switchTo(id);
    }
    try {
      yield* work();
    } finally {
      await switchBack();
    }
  } finally {
    release();
  }
}

const attachment = (part: Part) => (part.quoteId ? `https://x.com/i/status/${part.quoteId}` : undefined);

function control(replies: ReplyPolicy) {
  if (!replies) return undefined;
  if (replies[0] === 'verified') return { mode: 'Verified' };
  return { mode: replies[0] === 'following' ? 'Community' : 'ByInvitation' };
}

async function uploadAll(media: Media[]): Promise<string[]> {
  const ids: string[] = [];
  for (const item of media) ids.push(await upload(item));
  return ids;
}

async function* post(id: string, thread: Thread): AsyncGenerator<Ref> {
  if (thread.scheduledAt !== undefined) {
    const requests = [];
    for (const part of thread.parts) {
      const ids = await uploadAll(part.media);
      requests.push({
        status: part.text,
        attachment_url: attachment(part),
        ...(ids.length ? { media_ids: ids, possibly_sensitive: false } : {}),
      });
    }
    const [first, ...rest] = requests;
    const { data, refusal } = await mutate(await current(SCHEDULE), {
      execute_at: Math.floor(thread.scheduledAt / 1000),
      post_tweet_request: {
        ...first,
        ...(rest.length ? { thread_tweets: rest } : {}),
        ...(thread.replyTo
          ? {
              auto_populate_reply_metadata: true,
              in_reply_to_status_id: thread.replyTo,
              exclude_reply_user_ids: [],
            }
          : {}),
      },
    });
    if (!data?.scheduledtweet_v2_insert?.rest_id) throw refusal('Xが予約を受け付けませんでした');
    return;
  }
  const operation = await current(CREATE);
  let parent = thread.replyTo;
  for (const [index, part] of thread.parts.entries()) {
    const ids = await uploadAll(part.media);
    const card = part.poll && (await createPoll(part.poll));
    if (viewer() !== id)
      throw new Failure('account-changed', '投稿中にXのアカウントが切り替わったため、中止しました');
    const { data, refusal } = await mutate(operation, {
      tweet_text: part.text,
      attachment_url: attachment(part),
      card_uri: card,
      media: ids.length
        ? { media_entities: ids.map((media_id) => ({ media_id })), possibly_sensitive: false }
        : undefined,
      reply: parent && { in_reply_to_tweet_id: parent, exclude_reply_user_ids: [] },
      batch_compose: thread.parts.length > 1 ? (index ? 'BatchSubsequent' : 'BatchFirst') : undefined,
      conversation_control: parent ? undefined : control(thread.replies),
    });
    const tweet: string | undefined = data?.create_tweet?.tweet_results?.rest_id;
    if (!tweet) throw refusal('Xが投稿を受け付けませんでした');
    yield { id: tweet, url: `https://x.com/i/status/${tweet}` };
    parent = tweet;
  }
}

export const x: Agent = {
  async accounts(): Promise<Account[]> {
    const active = viewer();
    if (!active) throw new NotLoggedIn();
    const { users = [] } = await (await call(`${API}/account/multi/list.json`)).json();
    if (!users.some((user: { user_id: string }) => user.user_id === active)) {
      const { screen_name } = await (await call(`${API}/account/settings.json`)).json();
      users.unshift({ user_id: active, screen_name, name: screen_name });
    }
    return Promise.all(
      users.map(
        async (user: { user_id: string; screen_name: string; name: string; avatar_image_url?: string }) =>
          ({
            service: 'x',
            host: 'x.com',
            id: user.user_id,
            handle: user.screen_name,
            name: user.name,
            avatar: await thumbnail(user.avatar_image_url),
            limits: {
              text: 280,
              media: 4,
              pollOptions: 4,
              pollOptionLength: 25,
              pollMinSeconds: 5 * 60,
              pollMaxSeconds: 7 * 24 * 60 * 60,
              nativeQuote: true,
            },
          }) satisfies Account,
      ),
    );
  },

  publish: ({ id }: AccountId, thread: Thread) => asAccount(id, () => post(id, thread)),

  resolveMedia: download,
};
