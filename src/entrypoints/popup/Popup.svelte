<script lang="ts">
import { browser } from '#imports';
import { allJobs, type Job } from '../../background/store';
import { allowReporting, reportingAllowed, stopReporting } from '../../core/consent';
import type { BackgroundRequest } from '../../core/messages';
import { accountKey, SERVICE_NAMES } from '../../core/model';
import { servers } from '../../core/settings';
import Avatar from '../../ui/Avatar.svelte';
import Outcome from '../../ui/Outcome.svelte';
import { PickerState } from '../../ui/state.svelte';

const picker = new PickerState();
let jobs = $state.raw<Job[]>([]);
let added = $state<string[]>([]);
let address = $state('');
let message = $state('');
let searching = $state(false);
let reporting = $state(false);

const BUILT_IN = ['x.com', 'bsky.app', 'misskey.io', 'mastodon.social'];
let hosts = $derived([
  ...picker.hosts,
  ...Object.keys(picker.statuses).filter((host) => !picker.hosts.includes(host)),
]);
let scheduled = $derived(jobs.filter((job) => isLocal(job)));
let history = $derived(jobs.filter((job) => !isLocal(job)).slice(0, 30));

const isLocal = ({ state }: Job) => typeof state === 'object' && state.status === 'scheduled' && state.local;

async function send(request: BackgroundRequest) {
  const reply = await browser.runtime.sendMessage(request);
  if (reply?.error) message = reply.error;
  jobs = await allJobs();
}

async function search() {
  searching = true;
  await send({ type: 'discover' });
  searching = false;
}

function add(event: SubmitEvent) {
  event.preventDefault();
  message = '';
  const url = URL.parse(address.includes('://') ? address : `https://${address}`);
  if (url?.protocol !== 'https:') {
    message = 'サーバーのアドレスを確認してください';
    return;
  }
  // Must stay in the click's call stack: the browser only asks in response to a user action.
  void browser.permissions.request({ origins: [`https://${url.host}/*`] }).then((granted) => {
    if (!granted) {
      message = 'アクセスが許可されなかったため、追加していません';
      return;
    }
    address = '';
    return send({ type: 'add-server', host: url.host });
  });
}

const remove = (host: string) => send({ type: 'remove-server', host });
const allow = (host: string) => browser.permissions.request({ origins: [`https://${host}/*`] });

async function toggleReporting() {
  await (reporting ? allowReporting() : stopReporting());
  reporting = await reportingAllowed();
}

async function load() {
  reporting = await reportingAllowed();
  await picker.load();
  added = (await servers.getValue()).map(({ host }) => host).filter((host) => !BUILT_IN.includes(host));
  servers.watch((value) => {
    added = value.map(({ host }) => host).filter((host) => !BUILT_IN.includes(host));
  });
  jobs = await allJobs();
}
const loading = load();
</script>

{#await loading then}
  <main>
    <section>
      <header>
        <h2>アカウント</h2>
        <button onclick={search} disabled={searching}>{searching ? '確認中…' : '再確認'}</button>
      </header>
      {#each hosts as host (host)}
        {const status = $derived(picker.statuses[host])}
        <div class="host">
          <div class="title">
            {host}
            {#if added.includes(host)}<button onclick={() => remove(host)}>削除</button>{/if}
          </div>
          {#if !status}
            <div class="sub">未確認</div>
          {:else if 'error' in status}
            <div class="sub">
              {status.error}
              {#if status.error.includes('許可')}<button onclick={() => allow(host)}>許可する</button>{/if}
            </div>
          {:else}
            {#each status.accounts as account (accountKey(account))}
              <div class="account">
                <Avatar {account} size={28} />
                <span>{account.name} <span class="sub">@{account.handle}</span></span>
              </div>
            {/each}
          {/if}
        </div>
      {/each}
      <form onsubmit={add}>
        <input bind:value={address} placeholder="misskey.example" aria-label="サーバーのアドレス" required />
        <button>追加</button>
      </form>
      <div class="sub">MisskeyとMastodonのサーバーを追加できます</div>
      {#if message}<div class="message" role="alert">{message}</div>{/if}
    </section>

    {#if scheduled.length}
      <section>
        <h2>このブラウザで予約中</h2>
        {#each scheduled as job (job.id)}
          <div class="job">
            <div class="sub">{new Date(job.thread.scheduledAt ?? 0).toLocaleString('ja-JP')}</div>
            <div>{job.target.name}（{SERVICE_NAMES[job.target.service]}）</div>
            <div class="excerpt">{job.thread.parts[0]?.text}</div>
            <button onclick={() => send({ type: 'cancel', job: job.id })}>予約を取り消す</button>
          </div>
        {/each}
      </section>
    {/if}

    <section>
      <h2>不具合の報告</h2>
      <label>
        <input type="checkbox" bind:checked={reporting} onchange={toggleReporting} />
        同時投稿に失敗したとき、開発者に自動で報告する
      </label>
      <div class="sub">
        送るのは、投稿元と投稿先のSNSの種類、エラーの種類と番号、拡張機能内の発生箇所、投稿先のタブを使えなかったときの画面の大まかな区分と読み込み状況、拡張機能とブラウザのバージョンだけです。投稿の内容、アカウント、サーバー名は送りません。
      </div>
    </section>

    {#if history.length}
      <section>
        <h2>履歴</h2>
        {#each history as job (job.id)}
          <div class="job">
            <div class="sub">{new Date(job.createdAt).toLocaleString('ja-JP')}</div>
            <div class="excerpt">{job.thread.parts[0]?.text}</div>
            <Outcome
              row={{
                job: job.id,
                account: job.target,
                state: job.state === 'waiting' ? 'running' : job.state,
              }}
              retry={(id) => send({ type: 'retry', job: id })}
            />
          </div>
        {/each}
      </section>
    {/if}
  </main>
{/await}

<style>
  :global(body) {
    --bg: Canvas;
    --fg: CanvasText;
    width: 360px;
    margin: 0;
    font: 14px/1.5 system-ui, sans-serif;
  }
  section {
    padding: 12px 16px;
    border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
  }
  header,
  .title {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    margin: 0 0 4px;
    font-size: 15px;
  }
  .host {
    padding: 6px 0;
  }
  .title {
    font-weight: 600;
  }
  .account {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 4px 0;
  }
  .sub {
    color: color-mix(in srgb, CanvasText 65%, transparent);
    font-size: 12px;
  }
  form {
    display: flex;
    gap: 8px;
    padding-top: 8px;
  }
  label {
    display: flex;
    align-items: baseline;
    gap: 8px;
    cursor: pointer;
  }
  form input {
    flex: 1;
    min-width: 0;
    padding: 4px 8px;
  }
  .job {
    padding: 8px 0;
  }
  .excerpt {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .message {
    color: light-dark(#c62828, #ff8a80);
  }
</style>
