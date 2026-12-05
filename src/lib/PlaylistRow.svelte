<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import { getAuth } from "./auth.svelte.ts";
  import type { PlaylistResponse } from "./types";

  interface Props {
    playlist: PlaylistResponse;
    dimmed?: boolean;
    actions?: Snippet;
  }

  let { playlist, dimmed = false, actions }: Props = $props();

  const auth = getAuth();
</script>

<a
  href={playlist.id != null ? `#/playlists/${playlist.id}` : undefined}
  class="block"
>
  <div
    class="flex items-center justify-between rounded-lg bg-white p-4 shadow-sm transition-shadow hover:shadow-md dark:bg-[#1b1d1e] dark:shadow-black/30"
    class:opacity-50={dimmed}
  >
    <div class="min-w-0 flex-1">
      <h3
        class="truncate text-sm font-semibold text-slate-900 dark:text-neutral-100"
      >
        {playlist.name}
      </h3>
      <p class="text-xs text-slate-500 dark:text-neutral-400">
        {playlist.track_count} track{playlist.track_count !== 1 ? "s" : ""}
        {#if playlist.owner_id !== auth.me?.id}
          <span class="text-slate-300 dark:text-neutral-600">&middot;</span>
          From another user
        {/if}
        {#if playlist.description}
          <span class="text-slate-300 dark:text-neutral-600">&middot;</span>
          {playlist.description}
        {/if}
      </p>
    </div>
    {@render actions?.()}
  </div>
</a>
