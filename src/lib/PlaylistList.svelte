<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import SortControls from "./SortControls.svelte";
  import FilterControl from "./FilterControl.svelte";
  import { savedFilter, savedSort } from "./sort.svelte.ts";
  import PaginatedList from "./PaginatedList.svelte";
  import PlaylistRow from "./PlaylistRow.svelte";
  import {
    createPlaylist,
    deletePlaylist,
    fetchPlaylists,
    makePlaylistRequestId,
    playlistRevisionConflict,
  } from "./api";
  import { getAuth } from "./auth.svelte.ts";
  import type { PlaylistResponse } from "./types";

  const auth = getAuth();

  let list: { reload: () => Promise<void> } | undefined = $state();

  let showCreate = $state(false);
  let newName = $state("");
  let creating = $state(false);
  // Kept until the create goes through, so trying again after a failure
  // can't make the playlist twice.
  let createRequestId = makePlaylistRequestId();

  let menuOpenId = $state<string | null>(null);
  let deleting = $state<string | null>(null);
  // The name of a playlist a delete left alone for having changed since the
  // list loaded.
  let changedBeforeDelete = $state<string | null>(null);

  async function handleCreate(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    creating = true;
    try {
      await createPlaylist(newName.trim(), createRequestId);
      createRequestId = makePlaylistRequestId();
      await list?.reload();
      newName = "";
      showCreate = false;
    } catch {
      // ignore
    } finally {
      creating = false;
    }
  }

  // Deletes the playlist as listed, so a change made since on another device
  // stops the delete until the list has caught up.
  async function handleDelete(playlist: PlaylistResponse) {
    menuOpenId = null;
    changedBeforeDelete = null;
    deleting = playlist.id;
    try {
      await deletePlaylist(playlist.id, playlist.revision);
      await list?.reload();
    } catch (e) {
      if (playlistRevisionConflict(e) != null) {
        changedBeforeDelete = playlist.name;
        await list?.reload();
      }
    } finally {
      deleting = null;
    }
  }

  function handleWindowClick() {
    if (menuOpenId != null) menuOpenId = null;
  }
  const sort = savedSort("playlists", "playlists");

  const filterOptions = [
    { value: "mine", label: "Yours" },
    { value: "all", label: "All" },
    { value: "favorites", label: "Favorites" },
  ] as const;
  const filter = savedFilter(
    "playlists",
    filterOptions.map((option) => option.value),
  );

  function isOwn(playlist: PlaylistResponse) {
    return playlist.owner_id === auth.me?.id;
  }

  function canDelete(playlist: PlaylistResponse) {
    return isOwn(playlist) || auth.hasPermission("admin");
  }
</script>

<svelte:window onclick={handleWindowClick} />

<div class="mx-auto max-w-3xl">
  {#if showCreate}
    <form class="mb-4 flex gap-2" onsubmit={handleCreate}>
      <input
        type="text"
        bind:value={newName}
        placeholder="Playlist name..."
        class="flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-500 focus:outline-none dark:border-neutral-600 dark:bg-[#1b1d1e] dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus:border-neutral-400"
      />
      <button
        type="submit"
        disabled={creating || !newName.trim()}
        class="rounded-md bg-[#E6CEE3] px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] disabled:opacity-50 dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
      >
        {creating ? "Creating..." : "Create"}
      </button>
      <button
        type="button"
        class="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-neutral-300 dark:hover:bg-neutral-700"
        onclick={() => {
          showCreate = false;
          newName = "";
          createRequestId = makePlaylistRequestId();
        }}
      >
        Cancel
      </button>
    </form>
  {:else}
    <div class="mb-4 flex items-center justify-end">
      <button
        class="rounded-md bg-[#E6CEE3] px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
        onclick={() => (showCreate = true)}
      >
        + New playlist
      </button>
    </div>
  {/if}

  {#if changedBeforeDelete != null}
    <p class="mb-4 text-sm text-slate-500 dark:text-neutral-400">
      “{changedBeforeDelete}” changed since the list loaded, so it wasn't
      deleted. Delete it again to remove it as it is now.
    </p>
  {/if}

  <PaginatedList
    scope={`${sort.sortBy}/${sort.sortOrder}/${filter.value}`}
    bind:this={list}
    label="playlists"
    pageSize={100}
    empty={filter.value === "favorites"
      ? "No favorite playlists yet."
      : "No playlists yet."}
    loadPage={(offset, limit) =>
      fetchPlaylists({
        offset,
        limit,
        sortBy: sort.sortBy,
        sortOrder: sort.sortOrder,
        ownerId: filter.value === "mine" ? auth.me?.id : undefined,
        favorite: filter.value === "favorites" ? true : undefined,
      })}
  >
    {#snippet toolbar()}
      <div class="flex flex-wrap items-center gap-2">
        <SortControls
          kind="playlists"
          bind:sortBy={sort.sortBy}
          bind:sortOrder={sort.sortOrder}
        />
        <FilterControl options={[...filterOptions]} bind:value={filter.value} />
      </div>
    {/snippet}
    {#snippet children(playlists)}
      <div class="space-y-2">
        {#each playlists as playlist (playlist.id ?? playlist.name)}
          <div class="relative">
            <PlaylistRow {playlist} dimmed={deleting === playlist.id}>
              {#snippet actions()}
                {#if canDelete(playlist)}
                  <button
                    type="button"
                    aria-label="Playlist options"
                    class="ml-3 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-neutral-500 dark:hover:bg-neutral-700 dark:hover:text-neutral-300"
                    onclick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      menuOpenId =
                        menuOpenId === playlist.id ? null : playlist.id;
                    }}
                  >
                    <svg
                      class="h-4 w-4"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                    >
                      <circle cx="12" cy="5" r="2" />
                      <circle cx="12" cy="12" r="2" />
                      <circle cx="12" cy="19" r="2" />
                    </svg>
                  </button>
                {/if}
              {/snippet}
            </PlaylistRow>

            {#if menuOpenId === playlist.id}
              <div
                role="menu"
                tabindex="-1"
                class="absolute top-12 right-2 z-10 min-w-35 rounded-md bg-white py-1 shadow-lg ring-1 ring-black/5 dark:bg-[#1b1d1e] dark:shadow-black/50 dark:ring-white/10"
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  role="menuitem"
                  class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-red-600 hover:bg-slate-100 dark:text-red-400 dark:hover:bg-neutral-600"
                  onclick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleDelete(playlist);
                  }}
                >
                  <svg
                    class="h-4 w-4"
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                  Delete
                </button>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/snippet}
  </PaginatedList>
</div>
