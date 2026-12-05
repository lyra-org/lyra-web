<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { fetchArtists, fetchPlaylists, fetchReleases } from "./api";
  import AlbumCard from "./AlbumCard.svelte";
  import ArtistCard from "./ArtistCard.svelte";
  import LibraryTracks from "./LibraryTracks.svelte";
  import PaginatedList from "./PaginatedList.svelte";
  import PlaylistRow from "./PlaylistRow.svelte";
  import SortControls from "./SortControls.svelte";
  import type { FavoritesTab } from "./headerMix.svelte.ts";
  import { listFilters, recentlyFavorited, savedSort } from "./sort.svelte.ts";

  let { tab }: { tab: FavoritesTab } = $props();

  // Each tab is its own history entry, so they are links rather than ARIA tabs.
  const tabs: { value: FavoritesTab; label: string; href: string }[] = [
    { value: "tracks", label: "Tracks", href: "#/favorites" },
    { value: "albums", label: "Albums", href: "#/favorites/albums" },
    { value: "artists", label: "Artists", href: "#/favorites/artists" },
    { value: "playlists", label: "Playlists", href: "#/favorites/playlists" },
  ];

  const albumSort = savedSort("favorites/albums", "albums", recentlyFavorited);
  const artistSort = savedSort(
    "favorites/artists",
    "artists",
    recentlyFavorited,
  );
  const playlistSort = savedSort(
    "favorites/playlists",
    "playlists",
    recentlyFavorited,
  );
</script>

<h1 class="sr-only">Favorites</h1>
<nav aria-label="Favorites" class="mb-6 flex justify-center gap-1">
  {#each tabs as item (item.value)}
    <a
      href={item.href}
      aria-current={tab === item.value ? "page" : undefined}
      class="rounded-full px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#BB7FB5] {tab ===
      item.value
        ? 'bg-[#E6CEE3] text-slate-900 dark:bg-[#BB7FB5]/30 dark:text-neutral-100'
        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'}"
      >{item.label}</a
    >
  {/each}
</nav>

{#if tab === "tracks"}
  <LibraryTracks favorites />
{:else if tab === "albums"}
  <PaginatedList
    scope={`favorites/${albumSort.sortBy}/${albumSort.sortOrder}`}
    label="albums"
    empty="No favorite albums yet. Use the heart on an album's page to add it here."
    loadPage={(offset, limit) =>
      fetchReleases({
        offset,
        limit,
        sortBy: albumSort.sortBy,
        sortOrder: albumSort.sortOrder,
        filter: listFilters.favorites,
      })}
  >
    {#snippet toolbar()}
      <SortControls
        kind="albums"
        bind:sortBy={albumSort.sortBy}
        bind:sortOrder={albumSort.sortOrder}
      />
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
{:else if tab === "artists"}
  <PaginatedList
    scope={`favorites/${artistSort.sortBy}/${artistSort.sortOrder}`}
    label="artists"
    empty="No favorite artists yet. Use the heart on an artist's page to add them here."
    loadPage={(offset, limit) =>
      fetchArtists({
        offset,
        limit,
        sortBy: artistSort.sortBy,
        sortOrder: artistSort.sortOrder,
        filter: listFilters.favorites,
      })}
  >
    {#snippet toolbar()}
      <SortControls
        kind="artists"
        bind:sortBy={artistSort.sortBy}
        bind:sortOrder={artistSort.sortOrder}
      />
    {/snippet}
    {#snippet children(artists)}
      <div
        class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {#each artists as artist (artist.id ?? artist.name)}
          <ArtistCard {artist} />
        {/each}
      </div>
    {/snippet}
  </PaginatedList>
{:else}
  <div class="mx-auto max-w-3xl">
    <PaginatedList
      scope={`favorites/${playlistSort.sortBy}/${playlistSort.sortOrder}`}
      label="playlists"
      pageSize={100}
      empty="No favorite playlists yet. Use the heart on a playlist's page to add it here."
      loadPage={(offset, limit) =>
        fetchPlaylists({
          offset,
          limit,
          sortBy: playlistSort.sortBy,
          sortOrder: playlistSort.sortOrder,
          favorite: true,
        })}
    >
      {#snippet toolbar()}
        <SortControls
          kind="playlists"
          bind:sortBy={playlistSort.sortBy}
          bind:sortOrder={playlistSort.sortOrder}
        />
      {/snippet}
      {#snippet children(playlists)}
        <div class="space-y-2">
          {#each playlists as playlist (playlist.id ?? playlist.name)}
            <PlaylistRow {playlist} />
          {/each}
        </div>
      {/snippet}
    </PaginatedList>
  </div>
{/if}
