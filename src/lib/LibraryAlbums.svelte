<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import SortControls from "./SortControls.svelte";
  import FilterControl from "./FilterControl.svelte";
  import {
    listFilterOptions,
    listFilters,
    savedFilter,
    savedSort,
  } from "./sort.svelte.ts";
  import PaginatedList from "./PaginatedList.svelte";
  import { fetchReleases } from "./api";
  import { getAuth } from "./auth.svelte.ts";
  import AlbumCard from "./AlbumCard.svelte";
  import { getMergeSuggestionCounts } from "./mergeSuggestionCounts.svelte.ts";
  import MergeSuggestionsModal from "./MergeSuggestionsModal.svelte";

  interface Props {
    libraryId: string;
  }

  let { libraryId }: Props = $props();
  const sort = savedSort(
    untrack(() => `library/${libraryId}/albums`),
    "albums",
  );
  const filter = savedFilter(
    untrack(() => `library/${libraryId}/albums`),
    listFilterOptions.map((option) => option.value),
  );

  const auth = getAuth();
  let canManage = $derived(auth.hasPermission("manage_metadata"));
  let suggesting = $state(false);

  const suggestionCounts = getMergeSuggestionCounts();
  let suggested = $derived(suggestionCounts.count(libraryId) ?? 0);
  $effect(() => {
    if (canManage) void suggestionCounts.ensure(libraryId);
  });
</script>

<PaginatedList
  scope={`${libraryId}/${sort.sortBy}/${sort.sortOrder}/${filter.value}`}
  label="albums"
  empty={filter.value === "all"
    ? "No albums in this library."
    : "No matching albums."}
  loadPage={(offset, limit) =>
    fetchReleases({
      libraryId,
      offset,
      limit,
      sortBy: sort.sortBy,
      sortOrder: sort.sortOrder,
      filter: listFilters[filter.value],
    })}
>
  {#snippet toolbar()}
    <div class="flex flex-wrap items-center gap-2">
      <SortControls
        kind="albums"
        bind:sortBy={sort.sortBy}
        bind:sortOrder={sort.sortOrder}
      />
      <FilterControl options={listFilterOptions} bind:value={filter.value} />
      {#if canManage}
        <button
          type="button"
          aria-label={suggested > 0
            ? `Merge suggestions, ${suggested} to review`
            : undefined}
          class="flex h-9 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-600 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BB7FB5] sm:text-sm dark:border-neutral-700 dark:bg-[#1b1d1e] dark:text-neutral-300 dark:hover:bg-neutral-800"
          onclick={() => (suggesting = true)}
        >
          Merge suggestions
          {#if suggested > 0}
            <span
              class="flex h-4 min-w-4 items-center justify-center rounded-full bg-[#E6CEE3] px-1 text-[10px] font-semibold text-slate-900 dark:bg-[#BB7FB5] dark:text-white"
              aria-hidden="true">{suggested}</span
            >
          {/if}
        </button>
      {/if}
    </div>
  {/snippet}
  {#snippet children(albums)}
    <div
      class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
    >
      {#each albums as album (album.id ?? album.title)}
        <AlbumCard {album} />
      {/each}
    </div>
  {/snippet}
</PaginatedList>

{#if suggesting}
  <MergeSuggestionsModal {libraryId} onclose={() => (suggesting = false)} />
{/if}
