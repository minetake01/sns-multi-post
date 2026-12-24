import { browser } from '#imports';
import { diagnose, Failure, type Fault } from '../core/fault';
import type { ProgressRow, PublishResult } from '../core/messages';
import {
  type Account,
  type AccountId,
  accountKey,
  type LinkedPost,
  type Outcome,
  type Publication,
  type Ref,
} from '../core/model';
import { plan } from '../core/plan';
import { reportFailure } from './reports';
import { allJobs, deleteJob, findGroup, getJob, type Job, link, pruneJobs, putJob } from './store';
import { ask, withTab } from './tabs';

const ALARM = 'job:';
/** Past this, a post that missed its time waits for the user instead of appearing late. */
const LATE = 10 * 60_000;

const queues = new Map<string, Promise<unknown>>();
const origins = new Map<string, number>();

/** One account at a time, so the posts of a thread arrive in order and can reply to each other. */
function enqueue<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(
    key,
    run.catch(() => undefined),
  );
  return run;
}

/** Nothing has handled an error that gets here; the caller shows it to the user. */
function perform(source: AccountId, target: Account, work: () => Promise<void>): Promise<void> {
  return enqueue(accountKey(target), work).catch((error) => {
    reportFailure(diagnose(error).diagnosis, source.service, target.service);
    throw error;
  });
}

async function show(row: ProgressRow) {
  const tab = origins.get(row.batch);
  // The page may be gone; the popup keeps the history.
  if (tab !== undefined) await ask(tab, { type: 'progress', row }).catch(() => undefined);
}

async function settle(job: Job, state: Outcome) {
  job.state = state;
  // Attachments are only needed for as long as the job can still run.
  if (state.status === 'done' || (state.status === 'scheduled' && !state.local))
    for (const part of job.thread.parts) part.media = [];
  await putJob(job);
  await show({ batch: job.batch, job: job.id, account: job.target, state });
}

function fail(job: Job, { message, diagnosis }: Fault) {
  reportFailure(diagnosis, job.source.service, job.target.service);
  return settle(job, { status: 'failed', message, done: job.done });
}

export async function submit(publication: Publication, targets: Account[], tab?: number) {
  const batch = crypto.randomUUID();
  if (tab !== undefined) origins.set(batch, tab);
  await Promise.all(
    targets.map((target) =>
      perform(publication.author, target, () => start(crypto.randomUUID(), batch, publication, target)),
    ),
  );
  origins.delete(batch);
  await pruneJobs();
}

async function start(id: string, batch: string, publication: Publication, target: Account) {
  const report = (state: Outcome) => show({ batch, job: id, account: target, state });
  const key = accountKey(target);
  const copies = new Map<string, LinkedPost>();
  for (const source of [publication.replyTo, ...publication.items.map((item) => item.quote?.id)]) {
    const copy = source && (await findGroup(publication.author, source))?.members[key];
    if (source && copy) copies.set(source, copy);
  }
  const { replyTo } = publication;
  // An ordinary reply to someone else is not a cross-post; reporting it every time would be noise.
  if (replyTo && !copies.has(replyTo) && !(await attempted(replyTo, key))) return;
  let planned: ReturnType<typeof plan>;
  try {
    planned = plan(publication, target, (source) => copies.get(source), Date.now());
  } catch (error) {
    const { message, diagnosis } = diagnose(error);
    reportFailure(diagnosis, publication.author.service, target.service);
    return report({ status: 'failed', message, done: [] });
  }
  if (planned.kind === 'skip') return report({ status: 'skipped', reason: planned.reason });
  const job: Job = {
    id,
    batch,
    createdAt: Date.now(),
    source: publication.author,
    sourceIds: publication.items.map((item) => item.sourceId),
    sourceUrls: publication.items.map((item) => item.url),
    target,
    thread: planned.thread,
    notices: planned.notices,
    delivery: planned.delivery,
    state: 'waiting',
    done: [],
  };
  if (job.delivery === 'local') {
    await browser.alarms.create(ALARM + id, { when: job.thread.scheduledAt ?? 0 });
    return settle(job, { status: 'scheduled', local: true, notices: job.notices });
  }
  await run(job);
}

const attempted = async (sourceId: string, target: string) =>
  (await allJobs()).some((job) => accountKey(job.target) === target && job.sourceIds.includes(sourceId));

async function run(job: Job) {
  job.state = 'running';
  await putJob(job);
  await show({ batch: job.batch, job: job.id, account: job.target, state: 'running' });
  const { parts, replyTo } = job.thread;
  const thread = {
    ...job.thread,
    parts: parts.slice(job.done.length),
    replyTo: job.done.at(-1)?.id ?? replyTo,
    scheduledAt: job.delivery === 'service' ? job.thread.scheduledAt : undefined,
  };
  // The browser stops an idle worker even while it waits for a long upload.
  const alive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  let fault: Fault | undefined;
  try {
    const { target } = job;
    const result: PublishResult = await withTab(
      target.host,
      target.service === 'x' ? 'app' : 'session',
      (tab) =>
        ask(tab, {
          type: 'publish',
          account: { service: target.service, host: target.host, id: target.id },
          thread,
        }),
    );
    job.done.push(...result.refs);
    fault = result.fault;
  } catch (reason) {
    fault = diagnose(reason);
  } finally {
    clearInterval(alive);
  }
  if (fault) return fail(job, fault);
  if (thread.scheduledAt !== undefined)
    return settle(job, { status: 'scheduled', local: false, notices: job.notices });
  await linkCopies(job);
  const [first] = job.done;
  if (!first) throw new Error('A finished job must have posts');
  await settle(job, { status: 'done', url: first.url, notices: job.notices });
}

async function linkCopies(job: Job) {
  for (const [item, id] of job.sourceIds.entries()) {
    const refs = job.done.filter((_, i) => job.thread.parts[i]?.item === item);
    const [head, tail] = [refs[0], refs.at(-1)];
    if (!id || !head || !tail) continue;
    const post: Ref = { id, url: job.sourceUrls[item] ?? '' };
    await link(
      { ...job.source, key: accountKey(job.source), post },
      { ...job.target, key: accountKey(job.target), post: { head, tail } },
    );
  }
}

/** Continues after the last post that exists. */
export async function retry(id: string, tab?: number) {
  const job = await getJob(id);
  if (!job || typeof job.state !== 'object' || job.state.status !== 'failed') return;
  if (tab !== undefined) origins.set(job.batch, tab);
  if (job.thread.scheduledAt !== undefined && job.thread.scheduledAt <= Date.now()) job.delivery = 'local';
  await perform(job.source, job.target, () => run(job));
}

export async function cancel(id: string) {
  await browser.alarms.clear(ALARM + id);
  await deleteJob(id);
}

export async function onAlarm(name: string) {
  if (!name.startsWith(ALARM)) return;
  const job = await getJob(name.slice(ALARM.length));
  if (!job || typeof job.state !== 'object' || job.state.status !== 'scheduled') return;
  if (Date.now() - (job.thread.scheduledAt ?? 0) > LATE)
    return fail(job, diagnose(new Failure('late', '予約した時刻にブラウザが起動していませんでした')));
  await perform(job.source, job.target, () => run(job));
}

/** Runs whenever the worker starts; nothing from an earlier worker can still be running. */
export async function recover() {
  for (const job of await allJobs()) {
    if (job.state === 'running' || job.state === 'waiting')
      await fail(
        job,
        diagnose(
          new Failure(
            'interrupted',
            '投稿中に中断されました。投稿済みでないか確認してから再試行してください',
          ),
        ),
      );
    // Firefox forgets alarms when it closes.
    else if (job.state.status === 'scheduled' && job.state.local)
      await browser.alarms.create(ALARM + job.id, { when: job.thread.scheduledAt ?? 0 });
  }
}
