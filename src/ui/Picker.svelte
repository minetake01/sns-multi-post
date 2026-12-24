<svelte:options css="injected" />

<script lang="ts">
import { tick } from 'svelte';
import { accountKey, SERVICE_NAMES, type Service } from '../core/model';
import Avatar from './Avatar.svelte';
import type { PickerState } from './state.svelte';
import { palette } from './theme';

let {
  picker,
  service,
  discover,
  refreshActive,
}: {
  picker: PickerState;
  service: Service;
  discover: () => Promise<void>;
  refreshActive: () => void;
} = $props();

let button: HTMLButtonElement;
let menu: HTMLDivElement;
let open = $state(false);
let searching = $state(false);
let colors = $state('');
let place = $state('');
let selected = $derived(picker.selected);
let keys = $derived(selected.map(accountKey));
let problems = $derived(
  picker.hosts.flatMap((host) => {
    const status = picker.statuses[host];
    return status && 'error' in status ? [`${host}: ${status.error}`] : [];
  }),
);

async function search() {
  searching = true;
  try {
    await discover();
  } finally {
    searching = false;
  }
}

async function toggleMenu() {
  if (open) return menu.hidePopover();
  refreshActive();
  colors = palette(button);
  menu.showPopover();
  if (picker.hosts.some((host) => !picker.statuses[host])) void search();
  await tick();
  position();
}

function position() {
  const anchor = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  const left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8));
  const below = anchor.bottom + 8;
  const top = below + height < innerHeight ? below : Math.max(8, anchor.top - height - 8);
  place = `left:${left}px;top:${top}px`;
}

$effect(() => {
  void [picker.accounts.length, problems.length, searching];
  if (open) void tick().then(position);
});
</script>

<svelte:window onresize={() => open && position()} />

<div class="root {service}">
  <button
    bind:this={button}
    type="button"
    class={['trigger', { active: selected.length > 0 }]}
    aria-haspopup="true"
    aria-expanded={open}
    aria-label="同時投稿先を選ぶ（{selected.length}件選択中）"
    title="同時投稿先を選ぶ"
    onclick={toggleMenu}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 9v6m0-3h5c4 0 3-6 7-6M11 12c4 0 3 6 7 6" />
      <circle cx="5" cy="12" r="2.5" /><circle cx="19" cy="6" r="2.5" /><circle cx="19" cy="18" r="2.5" />
    </svg>
    {#if selected.length}<span class="count">{selected.length}</span>{/if}
  </button>

  <div
    bind:this={menu}
    popover="auto"
    class="menu"
    style="{colors};{place}"
    role="group"
    aria-label="同時投稿先"
    ontoggle={(event) => (open = event.newState === 'open')}
  >
    <header>
      <strong>同時に投稿</strong>
      <button type="button" class="text" disabled={searching} onclick={search}>
        {searching ? '確認中…' : 'アカウントを再確認'}
      </button>
    </header>
    {#each picker.accounts as account (accountKey(account))}
      <label>
        <Avatar {account} />
        <span class="who">
          <span class="name">{account.name}</span>
          <span class="sub">
            @{account.handle}{account.service === 'x' || account.service === 'bluesky' ? '' : `@${account.host}`}
            ・{SERVICE_NAMES[account.service]}
          </span>
        </span>
        <input
          type="checkbox"
          checked={keys.includes(accountKey(account))}
          onchange={() => picker.toggle(account)}
        />
      </label>
    {:else}
      <p>
        {searching
          ? 'ログイン中のアカウントを探しています…'
          : '他のアカウントが見つかりません。各SNSにログインしてから再確認してください。'}
      </p>
    {/each}
    {#if problems.length}
      <ul>
        {#each problems as problem (problem)}<li>{problem}</li>{/each}
      </ul>
    {/if}
  </div>
</div>

<style>
  .root {
    --accent: #1d9bf0;
    --radius: 999px;
    --height: 36px;
    display: inline-flex;
    align-items: center;
    font-family: inherit;
  }
  .bluesky {
    --accent: #006aff;
    --height: 33px;
  }
  .misskey {
    --accent: var(--MI_THEME-accent, #86b300);
    --radius: 6px;
    --height: 34px;
  }
  .mastodon {
    --accent: var(--color-bg-brand-base, #6364ff);
    --radius: 8px;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    background: none;
    border: 0;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: var(--height);
    height: var(--height);
    padding: 0 8px;
    border-radius: var(--radius);
    color: var(--accent);
    font-size: 14px;
    font-weight: 700;
  }
  .trigger:hover,
  .trigger[aria-expanded='true'] {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .trigger.active {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .trigger svg {
    width: 20px;
    height: 20px;
    fill: currentColor;
  }
  .trigger path {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
  .menu {
    position: fixed;
    inset: auto;
    box-sizing: border-box;
    width: min(340px, calc(100vw - 16px));
    max-height: min(480px, calc(100vh - 16px));
    margin: 0;
    padding: 8px 0;
    overflow: auto;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid color-mix(in srgb, var(--fg) 18%, transparent);
    border-radius: 14px;
    box-shadow: 0 8px 28px rgb(0 0 0 / 25%);
    font-size: 14px;
    line-height: 1.4;
    text-align: start;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 16px 8px;
  }
  .text {
    padding: 2px 4px;
    color: var(--accent);
    font-size: 12px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 16px;
    cursor: pointer;
  }
  label:hover {
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .who {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .name,
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    font-weight: 700;
  }
  .sub,
  ul,
  p {
    color: color-mix(in srgb, var(--fg) 65%, transparent);
    font-size: 12px;
  }
  input {
    flex: none;
    width: 18px;
    height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }
  p,
  ul {
    margin: 0;
    padding: 8px 16px;
    list-style: none;
  }
  ul {
    border-top: 1px solid color-mix(in srgb, var(--fg) 12%, transparent);
  }
</style>
