<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import { describeFill } from "./metadataFields";
  import type { MergePreview, TrackPosition } from "./types";

  interface Props {
    preview: MergePreview;
    // Names of the losers, by ID.
    names: Record<string, string>;
    // The winner's name, when the review isn't opened from the winner.
    winner?: string;
    artistName?: (id: string) => string;
    providerName?: (id: string) => string;
  }

  let {
    preview,
    names,
    winner,
    artistName = () => "Unknown artist",
    providerName = (id) => id,
  }: Props = $props();

  const NOUNS = {
    artist: "artist",
    release: "album",
    track: "track",
    genre: "genre",
    label: "label",
  };

  function count(n: number, noun: string): string {
    return `${n} ${noun}${n === 1 ? "" : "s"}`;
  }

  // Track numbers by disc, runs joined, as in "Disc 1: 1–4, 7".
  function positions(list: TrackPosition[]): string[] {
    const byDisc = new Map<number, number[]>();
    for (const { disc, track } of list) {
      byDisc.set(disc, [...(byDisc.get(disc) ?? []), track]);
    }
    return [...byDisc]
      .sort(([a], [b]) => a - b)
      .map(([disc, tracks]) => {
        const runs: string[] = [];
        const sorted = [...tracks].sort((a, b) => a - b);
        for (let i = 0; i < sorted.length;) {
          let j = i;
          while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
          runs.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`);
          i = j + 1;
        }
        return `Disc ${disc}: ${runs.join(", ")}`;
      });
  }

  let noun = $derived(NOUNS[preview.kind]);
  let into = $derived(winner ? `the kept ${noun}` : `this ${noun}`);
  let moved = $derived(
    [
      preview.counts.releases > 0 && count(preview.counts.releases, "album"),
      preview.counts.tracks > 0 && count(preview.counts.tracks, "track"),
      preview.counts.sources > 0 && count(preview.counts.sources, "file"),
      preview.counts.relatives > 0 &&
        count(preview.counts.relatives, "related genre"),
    ].filter((part) => part !== false),
  );
  let lockedNames = $derived(
    preview.locked_ids.map((id) =>
      id === preview.winner_id ? (winner ?? `This ${noun}`) : (names[id] ?? id),
    ),
  );
  let plans = $derived(preview.release_plans);
  let folded = $derived(
    plans.reduce((n, plan) => n + plan.folded_tracks.length, 0),
  );
  let movedDiscs = $derived(
    plans.reduce((n, plan) => n + plan.moved_discs.length, 0),
  );
  let keptApart = $derived(
    plans.reduce((n, plan) => n + plan.kept_apart.length, 0),
  );
  let removed = $derived(preview.removed_release_ids.length);
  // What the details hold, so that closing them hides no surprise.
  let summary = $derived(
    [
      folded > 0 && count(folded, "folded track"),
      movedDiscs > 0 && count(movedDiscs, "moved disc"),
      keptApart > 0 && `${count(keptApart, "position")} keeping both tracks`,
      preview.manual_fills.length > 0 &&
        count(preview.manual_fills.length, "manual value"),
      preview.kept_external_ids.length > 0 &&
        `${preview.kept_external_ids.length} ${preview.kept_external_ids.length === 1 ? "alias" : "aliases"}`,
      preview.locked_ids.length > 0 && `${preview.locked_ids.length} locked`,
    ].filter((part) => part !== false),
  );
</script>

{#snippet row(name: string)}
  <dt class="text-slate-500 dark:text-neutral-400">{name}</dt>
{/snippet}

<!-- With more than one loser, each loser's part of the plan under its name. -->
{#snippet planName(id: string)}
  {#if plans.length > 1}
    <p class="text-slate-500 dark:text-neutral-400">{names[id] ?? id}</p>
  {/if}
{/snippet}

<div class="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-2 text-sm">
  {#if winner}
    <span class="text-slate-500 dark:text-neutral-400">Keep</span>
    <p class="min-w-0 break-words text-slate-900 dark:text-neutral-100">
      {winner}
    </p>
  {/if}
  <span class="text-slate-500 dark:text-neutral-400">Merge in</span>
  <div class="min-w-0">
    {#each Object.values(names) as name, i (i)}
      <p class="break-words text-slate-900 dark:text-neutral-100">{name}</p>
    {/each}
    <p class="mt-1 text-slate-500 dark:text-neutral-400">
      {#if moved.length > 0}
        Brings {moved.join(" and ")} to {into}.
      {/if}
      {#if folded > 0}
        {count(folded, "track")}
        {folded === 1 ? "folds" : "fold"} into {into}'s matching tracks.
      {/if}
      {#if removed > 0}
        {count(removed, "album")} holding only these tracks
        {removed === 1 ? "goes" : "go"} with them.
      {/if}
      This can't be undone.
    </p>
  </div>
</div>

{#if summary.length > 0}
  <details class="mt-3 text-sm">
    <summary class="cursor-pointer text-slate-500 dark:text-neutral-400">
      {summary.join(" · ")}
    </summary>
    <dl class="mt-2 grid grid-cols-[9rem_1fr] gap-x-3 gap-y-2">
      {#if preview.manual_fills.length > 0}
        {@render row("Manual values")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each preview.manual_fills as fill (fill.key)}
            {@const { name, lines } = describeFill(fill, artistName)}
            <p class="break-words">{name}: {lines.join(", ")}</p>
          {/each}
        </dd>
      {/if}
      {#if preview.kept_external_ids.length > 0}
        {@render row("Aliases")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each preview.kept_external_ids as id (`${id.provider_id}/${id.id_type}/${id.id_value}`)}
            <p class="break-words">
              {providerName(id.provider_id)}
              {id.id_type}:
              <span class="font-mono text-xs break-all">{id.id_value}</span>
            </p>
          {/each}
        </dd>
      {/if}
      {#if folded > 0}
        {@render row("Folded tracks")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each plans as plan (plan.loser_id)}
            {#if plan.folded_tracks.length > 0}
              {@render planName(plan.loser_id)}
              {#each positions(plan.folded_tracks) as line, i (i)}
                <p>{line}</p>
              {/each}
            {/if}
          {/each}
          <p class="text-slate-500 dark:text-neutral-400">
            Each plays from both files.
          </p>
        </dd>
      {/if}
      {#if movedDiscs > 0}
        {@render row("Moved discs")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each plans as plan (plan.loser_id)}
            {#if plan.moved_discs.length > 0}
              {@render planName(plan.loser_id)}
              {#each plan.moved_discs as disc (disc.from)}
                <p>
                  {disc.new
                    ? `Disc ${disc.from} becomes disc ${disc.to}`
                    : `Disc ${disc.from} joins disc ${disc.to}, which it repeats`}
                </p>
              {/each}
            {/if}
          {/each}
        </dd>
      {/if}
      {#if keptApart > 0}
        {@render row("Both kept")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each plans as plan (plan.loser_id)}
            {#if plan.kept_apart.length > 0}
              {@render planName(plan.loser_id)}
              {#each positions(plan.kept_apart) as line, i (i)}
                <p>{line}</p>
              {/each}
            {/if}
          {/each}
          <p class="text-slate-500 dark:text-neutral-400">
            Their tags differ, so both tracks stay.
          </p>
        </dd>
      {/if}
      {#if lockedNames.length > 0}
        {@render row("Locked")}
        <dd class="min-w-0 text-slate-900 dark:text-neutral-100">
          {#each lockedNames as name, i (i)}
            <p class="break-words">{name}</p>
          {/each}
          <p class="text-slate-500 dark:text-neutral-400">
            The merge applies anyway.
          </p>
        </dd>
      {/if}
    </dl>
  </details>
{/if}
