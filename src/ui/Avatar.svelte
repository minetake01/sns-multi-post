<svelte:options css="injected" />

<script lang="ts">
import { siBluesky, siMastodon, siMisskey, siX } from 'simple-icons';
import type { Account } from '../core/model';

let { account, size = 36, badge = true }: { account: Account; size?: number; badge?: boolean } = $props();
const icons = { x: siX, bluesky: siBluesky, misskey: siMisskey, mastodon: siMastodon };
let icon = $derived(icons[account.service]);
</script>

<span class="avatar" style:--size="{size}px">
  {#if account.avatar}
    <img src={account.avatar} alt="" />
  {:else}
    <span class="initial">{Array.from(account.name)[0]}</span>
  {/if}
  {#if badge}
    <span class="badge" style:background="#{icon.hex}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon.path} /></svg>
    </span>
  {/if}
</span>

<style>
  .avatar {
    position: relative;
    flex: none;
    width: var(--size);
    height: var(--size);
  }
  img,
  .initial {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
    background: color-mix(in srgb, var(--fg) 15%, var(--bg));
    font-size: calc(var(--size) * 0.45);
    font-weight: 700;
  }
  .badge {
    position: absolute;
    right: -3px;
    bottom: -3px;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border: 2px solid var(--bg);
    border-radius: 50%;
  }
  .badge svg {
    width: 9px;
    height: 9px;
    fill: #fff;
  }
</style>
