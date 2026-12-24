<svelte:options css="injected" />

<script lang="ts">
import Outcome from './Outcome.svelte';
import type { ProgressState } from './state.svelte';
import { palette } from './theme';

let { progress, retry }: { progress: ProgressState; retry: (job: string) => void } = $props();
let panel: HTMLDivElement;
let colors = $state('');
let visible = $derived(progress.rows.length + progress.errors.length > 0);
let clean = $derived(
  !progress.errors.length &&
    progress.rows.every(
      (row) =>
        row.state !== 'running' &&
        (row.state.status === 'done' || row.state.status === 'scheduled') &&
        !row.state.notices.length,
    ),
);

$effect(() => {
  if (!visible) return panel.hidePopover();
  colors = palette(document.body);
  panel.showPopover();
});
$effect(() => {
  if (!visible || !clean) return;
  const timer = setTimeout(() => progress.clear(), 8000);
  return () => clearTimeout(timer);
});
</script>

<div bind:this={panel} popover="manual" class="panel" style={colors} role="status">
  <header>
    <strong>同時投稿</strong>
    <button type="button" aria-label="閉じる" onclick={() => progress.clear()}>✕</button>
  </header>
  {#each progress.errors as error (error)}<p>同時投稿できませんでした：{error}</p>{/each}
  {#each progress.rows as row (row.job)}<Outcome {row} {retry} />{/each}
</div>

<style>
  .panel {
    position: fixed;
    inset: auto 16px 16px auto;
    box-sizing: border-box;
    width: min(360px, calc(100vw - 32px));
    max-height: 60vh;
    margin: 0;
    padding: 8px 0;
    overflow: auto;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid color-mix(in srgb, var(--fg) 18%, transparent);
    border-radius: 14px;
    box-shadow: 0 8px 28px rgb(0 0 0 / 25%);
    font-size: 14px;
    line-height: 1.5;
  }
  header {
    display: flex;
    justify-content: space-between;
    padding: 4px 16px;
  }
  button {
    padding: 0 4px;
    color: inherit;
    font: inherit;
    cursor: pointer;
    background: none;
    border: 0;
  }
  p {
    margin: 0;
    padding: 8px 16px;
    font-size: 12px;
  }
</style>
