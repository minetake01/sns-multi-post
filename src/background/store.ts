import { type DBSchema, openDB } from 'idb';
import type { Account, AccountId, LinkedPost, Outcome, Ref, Thread } from '../core/model';

export interface Job {
  id: string;
  batch: string;
  createdAt: number;
  source: AccountId;
  sourceIds: (string | undefined)[];
  sourceUrls: (string | undefined)[];
  target: Account;
  thread: Thread;
  notices: string[];
  delivery: 'service' | 'local';
  state: 'waiting' | 'running' | Outcome;
  done: Ref[];
}

/** The same post on every account it was published to. */
interface Group {
  id: string;
  /** `service:host|postId` of every member's first and last post. */
  posts: string[];
  members: Record<string, LinkedPost>;
}

interface Schema extends DBSchema {
  jobs: { key: string; value: Job; indexes: { createdAt: number } };
  groups: { key: string; value: Group; indexes: { posts: string } };
}

/** Finished jobs stay long enough for a retry from the page and for a follow-up post to recognise them. */
const FINISHED_KEPT = 100;

const database = openDB<Schema>('sns-multi-post', 1, {
  upgrade(db) {
    db.createObjectStore('jobs', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
    db.createObjectStore('groups', { keyPath: 'id' }).createIndex('posts', 'posts', { multiEntry: true });
  },
});

export const putJob = async (job: Job) => void (await (await database).put('jobs', job));
export const getJob = async (id: string) => (await database).get('jobs', id);
export const deleteJob = async (id: string) => (await database).delete('jobs', id);
export const allJobs = async () => (await (await database).getAllFromIndex('jobs', 'createdAt')).reverse();

export async function pruneJobs() {
  const finished = (await allJobs()).filter((job) => typeof job.state === 'object');
  for (const job of finished.slice(FINISHED_KEPT)) await deleteJob(job.id);
}

const postKey = ({ service, host }: AccountId, id: string) => `${service}:${host}|${id}`;

export async function findGroup(account: AccountId, postId: string) {
  return (await database).getFromIndex('groups', 'posts', postKey(account, postId));
}

export async function link(
  source: AccountId & { key: string; post: Ref },
  target: AccountId & { key: string; post: LinkedPost },
) {
  const db = await database;
  const tx = db.transaction('groups', 'readwrite');
  const group = (await tx.store.index('posts').get(postKey(source, source.post.id))) ?? {
    id: crypto.randomUUID(),
    posts: [postKey(source, source.post.id)],
    members: { [source.key]: { head: source.post, tail: source.post } },
  };
  group.members[target.key] = target.post;
  group.posts = [
    ...new Set([...group.posts, postKey(target, target.post.head.id), postKey(target, target.post.tail.id)]),
  ];
  await tx.store.put(group);
  await tx.done;
}
