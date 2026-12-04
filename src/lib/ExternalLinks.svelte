<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { fetchEntityLinks } from "./api";
  import type { EntityLinkResponse } from "./types";

  interface Props {
    entityId: string;
    // Changes whenever the entity may have new IDs, such as the page's
    // reloaded value; each change fetches the links again.
    revision?: unknown;
    class?: string;
  }

  let { entityId, revision, class: className = "" }: Props = $props();

  let links = $state<EntityLinkResponse[]>([]);
  let shownFor = $state<string | null>(null);
  // Only the latest request may land, so a slow answer for the entity left
  // behind never shows.
  let latest = 0;

  $effect(() => {
    const id = entityId;
    void revision;
    untrack(() => load(id));
  });

  async function load(id: string) {
    const request = ++latest;
    try {
      const response = await fetchEntityLinks([id]);
      if (request !== latest) return;
      // By label, so "MusicBrainz release group" follows "MusicBrainz".
      links = (response.links[id] ?? [])
        .filter((link) => isWebUrl(link.url))
        .sort((a, b) => a.label.localeCompare(b.label));
      shownFor = id;
    } catch {
      // Links are extras; the page stands without them. A refetch after an
      // edit keeps what it had.
      if (request === latest && shownFor !== id) {
        links = [];
        shownFor = id;
      }
    }
  }

  function isWebUrl(url: string): boolean {
    try {
      const { protocol } = new URL(url);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }

  let shown = $derived(shownFor === entityId ? links : []);
</script>

{#if shown.length > 0}
  <div
    class="flex flex-wrap gap-2 text-sm text-slate-500 dark:text-neutral-400 {className}"
  >
    {#each shown as link, i (`${link.provider_id}/${link.id_type}`)}
      {#if i > 0}
        <span class="text-slate-300 dark:text-neutral-600">&middot;</span>
      {/if}
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        title={link.url}
        class="inline-flex items-center gap-0.5 hover:text-slate-700 hover:underline dark:hover:text-neutral-200"
      >
        {link.label}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          class="h-3 w-3 opacity-60"
          aria-hidden="true"
        >
          <path
            fill-rule="evenodd"
            d="M5.22 14.78a.75.75 0 0 0 1.06 0l7.22-7.22v5.69a.75.75 0 0 0 1.5 0v-7.5a.75.75 0 0 0-.75-.75h-7.5a.75.75 0 0 0 0 1.5h5.69l-7.22 7.22a.75.75 0 0 0 0 1.06Z"
            clip-rule="evenodd"
          />
        </svg>
      </a>
    {/each}
  </div>
{/if}
