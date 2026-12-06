<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { fetchTracks } from "./api";
  import SearchPicker from "./SearchPicker.svelte";
  import type { TrackResponse } from "./types";

  interface Props {
    placeholder: string;
    // Tracks already listed, left out of the results.
    exclude?: string[];
    onpick: (track: TrackResponse) => void;
  }

  let { placeholder, exclude, onpick }: Props = $props();

  async function search(query: string, signal: AbortSignal) {
    return (await fetchTracks({ query, limit: 8, signal })).items;
  }
</script>

<SearchPicker {placeholder} {search} {exclude} {onpick}>
  {#snippet row(track)}
    {track.title}
    <span class="text-slate-400 dark:text-neutral-500">
      {[
        track.artists?.map((a) => a.name).join(", "),
        track.releases?.[0]?.title,
      ]
        .filter(Boolean)
        .join(" · ")}
    </span>
  {/snippet}
</SearchPicker>
