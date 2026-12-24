<svelte:options css="injected" />

<script lang="ts">
import type { ProgressRow } from '../core/messages';
import { SERVICE_NAMES } from '../core/model';
import Avatar from './Avatar.svelte';

let { row, retry }: { row: Pick<ProgressRow, 'account' | 'state' | 'job'>; retry: (job: string) => void } =
  $props();
let state = $derived(row.state);
</script>

<div class="row">
  <Avatar account={row.account} size={30} />
  <div class="body">
    <div class="name">{row.account.name}<span>・{SERVICE_NAMES[row.account.service]}</span></div>
    {#if state === 'running'}
      <div class="note">投稿しています…</div>
    {:else if state.status === 'done'}
      <div class="note">
        ✓ 投稿しました <a href={state.url} target="_blank" rel="noreferrer">表示</a>
      </div>
    {:else if state.status === 'scheduled'}
      <div class="note">
        {state.local
          ? '✓ 予約しました（その時刻にこのブラウザが起動している必要があります）'
          : '✓ 予約しました'}
      </div>
    {:else if state.status === 'skipped'}
      <div class="note">投稿しませんでした：{state.reason}</div>
    {:else}
      <div class="note error">
        失敗しました：{state.message}
        {#if state.done.length}（{state.done.length}件は投稿済み）{/if}
        <button type="button" onclick={() => retry(row.job)}>
          {state.done.length ? '続きから再試行' : '再試行'}
        </button>
      </div>
    {/if}
    {#if state !== 'running' && 'notices' in state}
      {#each state.notices as notice (notice)}<div class="note">・{notice}</div>{/each}
    {/if}
  </div>
</div>

<style>
  .row {
    display: flex;
    gap: 12px;
    padding: 8px 16px;
  }
  .body {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .name {
    font-weight: 700;
  }
  .name span,
  .note {
    color: color-mix(in srgb, var(--fg) 70%, transparent);
    font-size: 12px;
    font-weight: 400;
  }
  .error {
    color: light-dark(#c62828, #ff8a80);
  }
  a,
  button {
    padding: 0;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
    background: none;
    border: 0;
  }
</style>
