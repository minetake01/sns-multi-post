import {
  type Account,
  type LinkedPost,
  type Media,
  type Part,
  type Poll,
  type Publication,
  type ReplyPolicy,
  SERVICE_NAMES,
  type Service,
  type Thread,
} from './model';
import { measure, splitText, translateText } from './text';

export type Plan =
  | { kind: 'skip'; reason: string }
  | { kind: 'publish'; thread: Thread; notices: string[]; delivery: 'service' | 'local' };

const PUBLIC_ONLY: Service[] = ['x', 'bluesky'];
const MASTODON_SCHEDULE_LEAD = 6 * 60_000;

export function plan(
  publication: Publication,
  target: Account,
  copyOf: (sourceId: string) => LinkedPost | undefined,
  now: number,
): Plan {
  const name = SERVICE_NAMES[target.service];
  if (publication.visibility === 'restricted')
    return { kind: 'skip', reason: '公開相手を限定した投稿なので、他のアカウントには投稿しません' };
  if (publication.visibility === 'followers' && PUBLIC_ONLY.includes(target.service))
    return { kind: 'skip', reason: `フォロワー限定の投稿です。${name}では全体公開になるため投稿しません` };

  const parent = publication.replyTo === undefined ? undefined : copyOf(publication.replyTo);
  if (publication.replyTo !== undefined && !parent)
    return { kind: 'skip', reason: '返信先に対応する投稿がこのアカウントにないため、投稿しません' };
  if (
    PUBLIC_ONLY.includes(target.service) &&
    publication.items.some((item) => item.media.some((media) => media.kind === 'audio'))
  )
    return { kind: 'skip', reason: `${name}には音声ファイルを投稿できません` };

  const notices = new Set<string>();
  const parts = publication.items.flatMap((item, index): Part[] => {
    const poll = item.poll && fitPoll(item.poll, target, notices);
    const copy = item.quote && copyOf(item.quote.id);
    const quoteId =
      copy && target.limits.nativeQuote && !(target.service === 'mastodon' && (item.media.length || poll))
        ? copy.head.id
        : undefined;

    const blocks = [translateText(item.text, publication.author, target)];
    let warning = item.warning;
    if (warning && PUBLIC_ONLY.includes(target.service)) {
      blocks.unshift(`⚠️ ${warning}`);
      warning = undefined;
      notices.add('注釈（CW）で本文を隠せないため、注釈を先頭に表示しました');
    }
    if (item.poll && !poll) {
      blocks.push(item.poll.options.map((option) => `・${option}`).join('\n'));
      notices.add('投票を作れないため、選択肢を本文に書きました');
    }
    if (item.quote && !quoteId) blocks.push(copy?.head.url ?? item.quote.url);

    const limit = target.limits.text - (warning ? measure(target.service, warning) : 0);
    const texts = splitText(
      blocks.filter(Boolean).join('\n\n'),
      (chunk) => measure(target.service, chunk) <= limit,
    );
    const media = groupMedia(item.media, target);
    if (poll && media.length && target.service !== 'misskey') media.unshift([]);
    const count = Math.max(texts.length, media.length);
    if (count > 1) notices.add(`${name}の上限に合わせて${count}件に分けました`);
    return Array.from({ length: count }, (_, i) => ({
      item: index,
      text: texts[i] ?? '',
      warning,
      media: media[i] ?? [],
      poll: i === 0 ? poll : undefined,
      quoteId: i === 0 ? quoteId : undefined,
    }));
  });

  const thread: Thread = {
    parts,
    replyTo: parent?.tail.id,
    visibility: publication.visibility,
    replies: parent ? undefined : fitReplies(publication.replies, target.service, notices),
    quotes: publication.quotes,
    scheduledAt: publication.scheduledAt,
  };
  if (publication.quotes !== 'everyone' && target.service !== 'bluesky' && target.service !== 'mastodon')
    notices.add(`${name}では引用を制限できません`);
  if (publication.quotes === 'followers' && target.service === 'bluesky') {
    thread.quotes = 'nobody';
    notices.add('Blueskyではフォロワー限定の引用を選べないため、引用を禁止にしました');
  }
  return { kind: 'publish', thread, notices: [...notices], delivery: delivery(thread, target.service, now) };
}

/** Falls to the browser when the service cannot hold this thread until its time. */
function delivery(
  { scheduledAt, parts, replies }: Thread,
  service: Service,
  now: number,
): 'service' | 'local' {
  if (scheduledAt === undefined) return 'service';
  switch (service) {
    case 'x':
      // X stores neither a poll nor a reply restriction with a scheduled post.
      return replies || parts.some((part) => part.poll) ? 'local' : 'service';
    case 'bluesky':
      return 'local';
    case 'misskey':
      return parts.length > 1 ? 'local' : 'service';
    case 'mastodon':
      return parts.length > 1 || scheduledAt - now < MASTODON_SCHEDULE_LEAD ? 'local' : 'service';
  }
}

function fitPoll(poll: Poll, { service, limits }: Account, notices: Set<string>): Poll | undefined {
  if (
    poll.options.length > limits.pollOptions ||
    poll.options.some((option) => measure(service, option) > limits.pollOptionLength)
  )
    return undefined;
  const fitted = { ...poll };
  if (poll.multiple && service === 'x') {
    fitted.multiple = false;
    notices.add('Xの投票は複数選択にできないため、単一選択にしました');
  }
  if (poll.seconds !== undefined || service !== 'misskey') {
    const wanted = poll.seconds ?? Number.POSITIVE_INFINITY;
    fitted.seconds = Math.round(Math.min(Math.max(wanted, limits.pollMinSeconds), limits.pollMaxSeconds));
    if (fitted.seconds !== wanted)
      notices.add(`${SERVICE_NAMES[service]}の範囲に合わせて投票期間を変更しました`);
  }
  return fitted;
}

/** Approximations always narrow the audience, never widen it. */
function fitReplies(replies: ReplyPolicy, service: Service, notices: Set<string>): ReplyPolicy {
  if (!replies) return undefined;
  if (service === 'misskey' || service === 'mastodon') {
    notices.add(`${SERVICE_NAMES[service]}では返信を制限できません`);
    return undefined;
  }
  if (service === 'bluesky') {
    if (!replies.includes('verified')) return replies;
    notices.add('Blueskyでは認証済みアカウント限定を選べないため、返信をメンション相手だけにしました');
    return ['mentioned'];
  }
  if (replies.length === 1 && replies[0] === 'verified') return replies;
  if (replies.includes('following')) return ['following'];
  if (replies.length !== 1 || replies[0] !== 'mentioned')
    notices.add('Xに同じ返信制限がないため、返信をメンション相手だけにしました');
  return ['mentioned'];
}

function groupMedia(media: Media[], { service, limits }: Account): Media[][] {
  const alone = (item: Media) =>
    (service === 'bluesky' && item.kind !== 'image') ||
    (service === 'mastodon' && (item.kind === 'video' || item.kind === 'audio'));
  const groups: Media[][] = [];
  for (const item of media) {
    const last = groups.at(-1);
    if (last && last.length < limits.media && !alone(item) && !last.some(alone)) last.push(item);
    else groups.push([item]);
  }
  return groups;
}
