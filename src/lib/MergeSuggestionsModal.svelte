<!--
This Source Code Form is subject to the terms of the Lyra Public License,
v1.0. If a copy of the Lyra Public License was not distributed with this file,
You can obtain one here:
www.meshiplaw.com/lyra.
-->

<script lang="ts">
  import {
    ApiError,
    applyMetadataChanges,
    fetchMergeSuggestions,
    fetchProviders,
    fetchReleasesByIds,
    previewMetadataChanges,
  } from "./api";
  import { catalogChanged } from "./catalog.svelte.ts";
  import { filledArtistIds } from "./metadataFields";
  import { staleReview, withExpected } from "./metadataChanges";
  import { loadArtistNames, providerDisplayName } from "./reviewNames";
  import type {
    MergePreview,
    MergeSuggestion,
    MergeSuggestionReason,
    MetadataChange,
    MetadataChangePreview,
    Page,
    ProviderResponse,
    ReleaseMergePlan,
    ReleaseResponse,
  } from "./types";
  import { getMergeSuggestionCounts } from "./mergeSuggestionCounts.svelte.ts";
  import MergeReview from "./MergeReview.svelte";
  import Modal from "./Modal.svelte";

  interface Props {
    libraryId: string;
    onclose: () => void;
  }

  let { libraryId, onclose }: Props = $props();

  interface Batch {
    items: { suggestion: MergeSuggestion; preview: MergePreview }[];
    leftOut: { suggestion: MergeSuggestion; reason: string }[];
  }

  const PAGE_SIZE = 20;
  // What one change set takes, as lyra-server's changes::check_set_size.
  const MAX_CHANGES = 50;
  const MAX_LOSERS = 50;
  // The most IDs one release lookup takes.
  const LOOKUP_SIZE = 100;

  const REASONS: Record<MergeSuggestionReason, string> = {
    linked: "Same IDs and tracks",
    conflicting_ids: "Share an ID, while other IDs differ",
    different_track: "Same IDs, but a disc holds other tracks",
    ambiguous_track_id: "Same IDs, but one track ID names two tracks",
    tracklist_differs: "Same barcode, different tracklists",
    same_title: "Same title and artists",
    disc_set: "Discs of one set",
  };

  let page = $state.raw<Page<MergeSuggestion> | null>(null);
  let offset = $state(0);
  let showDismissed = $state(false);
  let releases = $state<Record<string, ReleaseResponse>>({});
  let loading = $state(true);
  let busy = $state(false);
  // Which write `busy` waits for, for the button that started it.
  let dismissing = $state(false);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  // The merges under review, one change set, with the suggestions left out of
  // it and why.
  let reviewing = $state.raw<Batch | null>(null);
  // Suggestions picked for one merge, by key.
  let selected = $state<string[]>([]);
  // Names the review shows for credits and IDs a merge brings over.
  let artistNames = $state<Record<string, string>>({});
  let providers = $state.raw<ProviderResponse[]>([]);
  // Bumped to read the page again after a write.
  let reloads = $state(0);
  // A merge leaves the page behind showing albums that are gone.
  let merged = false;

  const suggestionCounts = getMergeSuggestionCounts();

  // Every control waits for whatever is in flight, so no two loads race.
  let idle = $derived(!busy && !loading);

  $effect(() => {
    void reloads;
    load(offset, showDismissed);
  });

  let request = 0;
  async function load(at: number, dismissed: boolean) {
    const current = ++request;
    loading = true;
    error = null;
    let steppedBack = false;
    try {
      const next = await fetchMergeSuggestions({
        libraryId,
        includeDismissed: dismissed,
        offset: at,
        limit: PAGE_SIZE,
      });
      if (current !== request) return;
      // Only the undismissed count for the badge.
      if (!dismissed) suggestionCounts.track(libraryId, next.total);
      // A page emptied by merges and dismissals steps back to the last one,
      // which the effect then reads.
      if (next.items.length === 0 && next.total > 0 && at > 0) {
        steppedBack = true;
        offset = Math.floor((next.total - 1) / PAGE_SIZE) * PAGE_SIZE;
        return;
      }
      await loadReleases(next.items);
      if (current !== request) return;
      page = next;
    } catch (err) {
      if (current === request) {
        error =
          err instanceof Error ? err.message : "Failed to load suggestions";
      }
    } finally {
      if (current === request && !steppedBack) loading = false;
    }
  }

  async function loadReleases(items: MergeSuggestion[]) {
    const ids = [
      ...new Set(items.flatMap((s) => [s.winner_id, ...s.loser_ids])),
    ].filter((id) => !(id in releases));
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += LOOKUP_SIZE) {
      chunks.push(ids.slice(i, i + LOOKUP_SIZE));
    }
    const found = await Promise.all(chunks.map(fetchReleasesByIds));
    for (const release of found.flat()) releases[release.id] = release;
  }

  function title(id: string): string {
    return releases[id]?.title ?? "Unknown album";
  }

  function details(id: string): string {
    const release = releases[id];
    if (!release) return "";
    const tracks = release.track_count;
    return [
      release.artists?.map((a) => a.name).join(", "),
      release.release_date?.slice(0, 4),
      tracks != null && `${tracks} ${tracks === 1 ? "track" : "tracks"}`,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function name(id: string): string {
    const rest = details(id);
    return rest ? `${title(id)} · ${rest}` : title(id);
  }

  function count(n: number, noun: string): string {
    return `${n} ${noun}${n === 1 ? "" : "s"}`;
  }

  // What a merge would do to the tracks, in one line.
  function planSummary(suggestion: MergeSuggestion): string {
    const sum = (part: (plan: ReleaseMergePlan) => number) =>
      suggestion.release_plans.reduce((n, plan) => n + part(plan), 0);
    const folded = sum((p) => p.folded_tracks.length);
    const moved = sum((p) => p.moved_discs.length);
    const apart = sum((p) => p.kept_apart.length);
    const parts = [
      folded > 0 &&
        `${count(folded, "track")} ${folded === 1 ? "folds" : "fold"} together`,
      moved > 0 && `${count(moved, "disc")} ${moved === 1 ? "moves" : "move"}`,
      apart > 0 && `${count(apart, "position")} keeping both tracks`,
    ].filter((part) => part !== false);
    return parts.length > 0 ? parts.join(" · ") : "No tracks fold together";
  }

  function mergeOf(suggestion: MergeSuggestion): MetadataChange {
    return {
      action: "merge",
      winner_id: suggestion.winner_id,
      loser_ids: suggestion.loser_ids,
    };
  }

  function releaseIds(suggestion: MergeSuggestion): string[] {
    return [suggestion.winner_id, ...suggestion.loser_ids];
  }

  function keyOf(suggestion: MergeSuggestion): string {
    return releaseIds(suggestion).join(",");
  }

  let selectable = $derived(page?.items.filter((s) => !s.dismissed) ?? []);
  let picked = $derived(selectable.filter((s) => selected.includes(keyOf(s))));

  function toggle(suggestion: MergeSuggestion) {
    const key = keyOf(suggestion);
    selected = selected.includes(key)
      ? selected.filter((k) => k !== key)
      : [...selected, key];
  }

  // The operation of a failed change set that answered for it: 400, 403, 404
  // or a 409 other than a stale `expected`, which the server reports at the
  // operation's index. A failure without one, such as a missing permission
  // or a set past its size, holds for the whole set.
  function failedIndex(err: unknown): number | null {
    if (!(err instanceof ApiError)) return null;
    if (![400, 403, 404, 409].includes(err.status)) return null;
    const body = err.body as { index?: unknown; code?: unknown } | undefined;
    if (body?.code != null) return null;
    return typeof body?.index === "number" ? body.index : null;
  }

  // A 409 holds for the set rather than one suggestion when the next merge
  // answers with it too: a sync running on the library fails every merge at
  // its own index, in the same shape as releases in different libraries.
  function sameConflict(err: unknown, conflict: string | null): boolean {
    return (
      conflict != null &&
      err instanceof ApiError &&
      err.status === 409 &&
      err.message === conflict
    );
  }

  function conflictOf(err: unknown): string | null {
    return err instanceof ApiError && err.status === 409 ? err.message : null;
  }

  function reasonOf(err: unknown): string {
    if (err instanceof ApiError && err.status === 404) {
      return "One of its albums is gone";
    }
    return err instanceof Error ? err.message : "Can't merge";
  }

  // Previews the suggestions' merges as one set. A merge that fails its
  // preview leaves the set with the server's reason, and the rest are
  // previewed again.
  async function previewBatch(
    suggestions: MergeSuggestion[],
    leftOut: Batch["leftOut"],
    conflict: string | null = null,
  ): Promise<Batch> {
    let rest = suggestions;
    while (rest.length > 0) {
      try {
        const previews = await previewMetadataChanges(rest.map(mergeOf));
        return {
          items: rest.map((suggestion, i) => ({
            suggestion,
            preview: previews[i] as MergePreview,
          })),
          leftOut,
        };
      } catch (err) {
        const index = failedIndex(err);
        if (index == null || sameConflict(err, conflict)) throw err;
        conflict = conflictOf(err);
        leftOut = [
          ...leftOut,
          { suggestion: rest[index], reason: reasonOf(err) },
        ];
        rest = rest.filter((_, i) => i !== index);
      }
    }
    return { items: [], leftOut };
  }

  // A change set applies in order and sees what each merge before it did, while
  // its preview doesn't: a suggestion sharing an album with an earlier one
  // would reach an album already merged away, or merge one its review didn't
  // show. Those, and any past what one set takes, wait for another batch.
  function batchable(suggestions: MergeSuggestion[]) {
    const kept: MergeSuggestion[] = [];
    const leftOut: Batch["leftOut"] = [];
    const seen = new Set<string>();
    let losers = 0;
    for (const suggestion of suggestions) {
      const ids = releaseIds(suggestion);
      if (ids.some((id) => seen.has(id))) {
        leftOut.push({
          suggestion,
          reason: "Shares an album with another selected suggestion",
        });
      } else if (kept.length >= MAX_CHANGES) {
        leftOut.push({
          suggestion,
          reason: `One merge takes at most ${MAX_CHANGES} suggestions`,
        });
      } else if (losers + suggestion.loser_ids.length > MAX_LOSERS) {
        leftOut.push({
          suggestion,
          reason: `One merge takes in at most ${MAX_LOSERS} albums`,
        });
      } else {
        kept.push(suggestion);
        losers += suggestion.loser_ids.length;
        for (const id of ids) seen.add(id);
      }
    }
    return { kept, leftOut };
  }

  async function review(suggestions: MergeSuggestion[]) {
    busy = true;
    error = null;
    notice = null;
    try {
      const { kept, leftOut } = batchable(suggestions);
      showReview(await previewBatch(kept, leftOut));
    } catch (err) {
      error = err instanceof Error ? err.message : "Failed to check the merge";
    } finally {
      busy = false;
    }
  }

  function showReview(batch: Batch) {
    reviewing = batch;
    const fills = batch.items.flatMap((item) => item.preview.manual_fills);
    loadArtistNames(artistNames, filledArtistIds(fills));
    if (providers.length === 0) {
      fetchProviders()
        .then((loaded) => (providers = loaded))
        .catch(() => {});
    }
  }

  // Reads the page again once a write lands. The badge's count no longer
  // holds from that moment: the reload's total replaces it while the dismissed
  // stay hidden, and otherwise, or if the dialog goes first, the badge reads
  // its own.
  function afterWrite() {
    suggestionCounts.invalidate(libraryId);
    if (showDismissed) void suggestionCounts.ensure(libraryId);
    loading = true;
    reloads += 1;
  }

  // The set applies whole or not at all, so a failure merged nothing.
  async function merge() {
    if (!reviewing || reviewing.items.length === 0) return;
    const batch = reviewing;
    const changes = batch.items.map((item) => mergeOf(item.suggestion));
    busy = true;
    error = null;
    notice = null;
    try {
      await applyMetadataChanges(
        withExpected(
          changes,
          batch.items.map((item) => ({ action: "merge", ...item.preview })),
        ),
      );
      merged = true;
      reviewing = null;
      selected = [];
      notice =
        batch.items.length === 1
          ? `Merged into ${title(batch.items[0].suggestion.winner_id)}.`
          : `Merged ${count(batch.items.length, "set")} of albums.`;
      // Their track counts changed.
      for (const item of batch.items) {
        delete releases[item.suggestion.winner_id];
      }
      afterWrite();
    } catch (err) {
      await reviewAgain(batch, changes, err);
    } finally {
      busy = false;
    }
  }

  async function reviewAgain(
    batch: Batch,
    changes: MetadataChange[],
    failure: unknown,
  ) {
    const suggestions = batch.items.map((item) => item.suggestion);
    try {
      const current = await staleReview(changes, failure);
      if (current) {
        showReview({
          items: suggestions.map((suggestion, i) => ({
            suggestion,
            preview: current[i] as MergePreview,
          })),
          leftOut: batch.leftOut,
        });
        notice =
          "Nothing was merged: the albums changed since you reviewed them. This is the merge as it stands now.";
        return;
      }
      const index = failedIndex(failure);
      if (index == null) {
        error = `Nothing was merged: ${
          failure instanceof Error ? failure.message : "the merge failed"
        }`;
        return;
      }
      const left = {
        suggestion: suggestions[index],
        reason: reasonOf(failure),
      };
      const rest = suggestions.filter((_, i) => i !== index);
      const conflict = conflictOf(failure);
      // A conflict the whole set may share, such as a running sync, keeps
      // the review to try again.
      const keep = (message: string) => {
        error = `Nothing was merged: ${message}`;
      };
      if (conflict != null && rest.length === 0) return keep(conflict);
      let next: Batch;
      try {
        next = await previewBatch(rest, [...batch.leftOut, left], conflict);
      } catch (previewErr) {
        if (sameConflict(previewErr, conflict)) return keep(conflict!);
        throw previewErr;
      }
      showReview(next);
      const name = title(left.suggestion.winner_id);
      notice =
        next.items.length > 0
          ? `Nothing was merged: ${name} can't merge now. The rest are below.`
          : `Nothing was merged: ${name} can't merge now.`;
    } catch (previewErr) {
      reviewing = null;
      error = `Nothing was merged: ${
        previewErr instanceof Error
          ? previewErr.message
          : "failed to check the merge"
      }`;
    }
  }

  // Dismissing keeps the albums apart, which restoring withdraws, so neither
  // asks to confirm.
  async function setDismissed(suggestion: MergeSuggestion, dismiss: boolean) {
    busy = true;
    error = null;
    notice = null;
    try {
      await applyMetadataChanges([
        {
          action: dismiss
            ? "dismiss_merge_suggestion"
            : "restore_merge_suggestion",
          release_ids: releaseIds(suggestion),
        },
      ]);
      if (dismiss) selected = selected.filter((k) => k !== keyOf(suggestion));
      afterWrite();
    } catch (err) {
      error =
        err instanceof Error
          ? err.message
          : dismiss
            ? "Failed to dismiss"
            : "Failed to restore";
    } finally {
      busy = false;
    }
  }

  // Dismisses the picked suggestions as one change set, which applies whole
  // or not at all. Dismissals don't look at runs, and each keeps its own
  // albums apart, so suggestions sharing an album dismiss together.
  async function dismissPicked() {
    const suggestions = picked;
    if (suggestions.length === 0) return;
    if (suggestions.length > MAX_CHANGES) {
      error = `Dismiss at most ${MAX_CHANGES} suggestions at once.`;
      return;
    }
    busy = true;
    dismissing = true;
    error = null;
    notice = null;
    try {
      await applyMetadataChanges(
        suggestions.map((suggestion) => ({
          action: "dismiss_merge_suggestion",
          release_ids: releaseIds(suggestion),
        })),
      );
      selected = [];
      notice = `Dismissed ${count(suggestions.length, "suggestion")}.`;
      afterWrite();
    } catch (err) {
      const index = failedIndex(err);
      const reason = reasonOf(err);
      error =
        index != null && suggestions[index]
          ? `Nothing was dismissed: ${title(suggestions[index].winner_id)} can't be dismissed, as ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.`
          : `Nothing was dismissed: ${reason}`;
    } finally {
      busy = false;
      dismissing = false;
    }
  }

  function close() {
    if (busy) return;
    // A count the dialog read after its merges already follows them.
    if (merged) suggestionCounts.carry(libraryId, catalogChanged);
    // Closed before the reload after a write landed, the badge reads it.
    void suggestionCounts.ensure(libraryId);
    onclose();
  }

  // A read landing after the dialog is gone, as when an album link leads
  // away, changes nothing. Its writes left the count to read again.
  $effect(() => () => {
    request += 1;
  });

  let last = $derived(
    page ? Math.min(page.offset + page.items.length, page.total) : 0,
  );
</script>

{#snippet listToolbar()}
  <label
    class="flex items-center gap-1.5 text-xs text-slate-600 dark:text-neutral-300"
  >
    <input
      type="checkbox"
      class="h-4 w-4 accent-[#BB7FB5]"
      checked={showDismissed}
      disabled={!idle}
      onchange={(e) => {
        showDismissed = e.currentTarget.checked;
        offset = 0;
        selected = [];
        notice = null;
      }}
    />
    Show dismissed
  </label>
{/snippet}

{#snippet selectionToolbar()}
  <div class="flex flex-wrap items-center justify-between gap-2">
    {@render listToolbar()}
    {#if selectable.length > 0}
      <div class="flex items-center gap-1 text-xs">
        <button
          type="button"
          disabled={!idle || picked.length === selectable.length}
          class="rounded px-2 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
          onclick={() => (selected = selectable.map(keyOf))}
        >
          Select all
        </button>
        <button
          type="button"
          disabled={!idle || picked.length === 0}
          class="rounded px-2 py-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
          onclick={() => (selected = [])}
        >
          Select none
        </button>
      </div>
    {/if}
  </div>
{/snippet}

<!-- One merge of a batch, closed to a line naming the kept album and what
it gains. -->
{#snippet batchItem(suggestion: MergeSuggestion, preview: MergePreview)}
  {@const sum = (part: (plan: ReleaseMergePlan) => number) =>
    preview.release_plans.reduce((n, plan) => n + part(plan), 0)}
  {@const folded = sum((plan) => plan.folded_tracks.length)}
  {@const moved = sum((plan) => plan.moved_discs.length)}
  {@const apart = sum((plan) => plan.kept_apart.length)}
  {@const aliases = preview.kept_external_ids.length}
  <details>
    <summary
      class="cursor-pointer py-2 text-sm text-slate-900 dark:text-neutral-100"
    >
      {title(suggestion.winner_id)}
      <span class="text-slate-500 dark:text-neutral-400">
        · {[
          `takes in ${count(suggestion.loser_ids.length, "album")}`,
          folded > 0 &&
            `${count(folded, "track")} ${folded === 1 ? "folds" : "fold"}`,
          moved > 0 &&
            `${count(moved, "disc")} ${moved === 1 ? "moves" : "move"}`,
          apart > 0 && `${count(apart, "position")} keeping both tracks`,
          preview.manual_fills.length > 0 &&
            count(preview.manual_fills.length, "manual value"),
          aliases > 0 && `${aliases} ${aliases === 1 ? "alias" : "aliases"}`,
          preview.locked_ids.length > 0 &&
            `${preview.locked_ids.length} locked`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </summary>
    <div class="pb-3 pl-4">
      {@render single(suggestion, preview)}
    </div>
  </details>
{/snippet}

{#snippet single(suggestion: MergeSuggestion, preview: MergePreview)}
  <MergeReview
    {preview}
    artistName={(id) => artistNames[id] ?? "Unknown artist"}
    providerName={(id) => providerDisplayName(providers, id)}
    winner={name(suggestion.winner_id)}
    names={Object.fromEntries(suggestion.loser_ids.map((id) => [id, name(id)]))}
  />
{/snippet}

{#snippet album(id: string, kept: boolean)}
  <li class="min-w-0">
    <p class="flex min-w-0 items-center gap-1.5">
      <a
        href="#/albums/{id}"
        class="min-w-0 truncate text-slate-900 hover:underline dark:text-neutral-100"
        title={title(id)}>{title(id)}</a
      >
      {#if kept}
        <span
          class="shrink-0 rounded bg-[#E6CEE3] px-1.5 text-xs text-slate-900 dark:bg-[#BB7FB5] dark:text-white"
          title="A merge keeps this album">Kept</span
        >
      {/if}
    </p>
    {#if details(id)}
      <p class="truncate text-xs text-slate-500 dark:text-neutral-400">
        {details(id)}
      </p>
    {/if}
  </li>
{/snippet}

<Modal
  title="Merge suggestions"
  width="wide"
  toolbar={reviewing ? undefined : selectionToolbar}
  onclose={close}
>
  {#if notice}
    <p class="text-sm font-medium text-slate-900 dark:text-neutral-100">
      {notice}
    </p>
  {/if}
  {#if reviewing}
    {@const items = reviewing.items}
    {#if items.length === 1 && reviewing.leftOut.length === 0}
      {@render single(items[0].suggestion, items[0].preview)}
    {:else}
      {#if items.length > 0}
        {@const albums = items.reduce(
          (n, item) => n + 1 + item.suggestion.loser_ids.length,
          0,
        )}
        <p class="text-sm text-slate-900 dark:text-neutral-100">
          Merge {count(items.length, "set")} of albums: {albums} albums fold into
          {items.length}. This can't be undone.
        </p>
        <div
          class="divide-y divide-slate-200 border-y border-slate-200 dark:divide-neutral-700 dark:border-neutral-700"
        >
          {#each items as item (keyOf(item.suggestion))}
            {@render batchItem(item.suggestion, item.preview)}
          {/each}
        </div>
      {:else}
        <p class="text-sm text-slate-900 dark:text-neutral-100">
          None of the selected suggestions can merge.
        </p>
      {/if}
      {#if reviewing.leftOut.length > 0}
        <div class="text-sm">
          <p class="text-slate-500 dark:text-neutral-400">
            Left out, and kept on the list:
          </p>
          <ul class="mt-1 space-y-1">
            {#each reviewing.leftOut as left (keyOf(left.suggestion))}
              <li class="text-slate-900 dark:text-neutral-100">
                {title(left.suggestion.winner_id)}
                <span class="text-slate-500 dark:text-neutral-400">
                  · {left.reason}</span
                >
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}
  {:else if loading && !page}
    <p class="text-sm text-slate-500 dark:text-neutral-400">Loading…</p>
  {:else if page}
    {#if page.items.length === 0}
      <p class="text-sm text-slate-500 dark:text-neutral-400">
        {showDismissed
          ? "No merge suggestions in this library."
          : "No merge suggestions in this library. Dismissed ones stay hidden."}
      </p>
    {:else}
      <p class="text-sm text-slate-500 dark:text-neutral-400">
        Albums that may be one, which automatic merging left apart.
      </p>
      <ul
        class="divide-y divide-slate-200 text-sm dark:divide-neutral-700"
        aria-busy={loading}
      >
        {#each page.items as suggestion (keyOf(suggestion))}
          <li class="flex gap-3 py-3">
            {#if suggestion.dismissed}
              <span class="w-4 shrink-0"></span>
            {:else}
              <input
                type="checkbox"
                class="mt-0.5 h-4 w-4 shrink-0 accent-[#BB7FB5]"
                aria-label="Select {title(suggestion.winner_id)}"
                checked={selected.includes(keyOf(suggestion))}
                disabled={!idle}
                onchange={() => toggle(suggestion)}
              />
            {/if}
            <div class="min-w-0 flex-1">
              <p class="text-xs text-slate-500 dark:text-neutral-400">
                {REASONS[suggestion.reason]}{suggestion.dismissed
                  ? " · Dismissed"
                  : ""}
              </p>
              <ul class="mt-1 space-y-1">
                {@render album(suggestion.winner_id, true)}
                {#each suggestion.loser_ids as id (id)}
                  {@render album(id, false)}
                {/each}
              </ul>
              <div
                class="mt-2 flex flex-wrap items-center justify-between gap-2"
              >
                <p class="text-xs text-slate-500 dark:text-neutral-400">
                  {planSummary(suggestion)}
                </p>
                <div class="flex items-center gap-1">
                  {#if suggestion.dismissed}
                    <button
                      type="button"
                      disabled={!idle}
                      class="rounded-md px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
                      title="Suggest these albums again, and let automatic merging join them"
                      onclick={() => setDismissed(suggestion, false)}
                    >
                      Restore
                    </button>
                  {:else}
                    <button
                      type="button"
                      disabled={!idle}
                      class="rounded-md px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
                      title="Keep these albums apart; automatic merging won't join them"
                      onclick={() => setDismissed(suggestion, true)}
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      disabled={!idle}
                      class="rounded-md bg-[#E6CEE3] px-2.5 py-1 text-xs font-medium text-slate-900 hover:bg-[#d4b5cf] disabled:opacity-50 dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
                      onclick={() => review([suggestion])}
                    >
                      Review merge
                    </button>
                  {/if}
                </div>
              </div>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
  {#if error}
    <p class="text-sm text-red-600 dark:text-red-400">{error}</p>
  {/if}

  {#snippet footer()}
    {#if reviewing}
      <button
        type="button"
        disabled={busy}
        class="rounded-md px-4 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
        onclick={() => {
          reviewing = null;
          notice = null;
          error = null;
        }}
      >
        Back
      </button>
      {#if reviewing.items.length > 0}
        <button
          type="button"
          disabled={busy}
          class="rounded-md bg-red-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-700 dark:hover:bg-red-600"
          onclick={merge}
        >
          {busy
            ? "Merging…"
            : reviewing.items.length === 1
              ? "Merge"
              : `Merge ${reviewing.items.length} sets`}
        </button>
      {/if}
    {:else}
      {#if page && page.total > PAGE_SIZE}
        <span
          class="mr-auto self-center text-xs text-slate-500 dark:text-neutral-400"
        >
          {page.offset + 1}–{last} of {page.total}
        </span>
        <button
          type="button"
          disabled={!idle || offset === 0}
          class="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
          onclick={() => {
            offset = Math.max(0, offset - PAGE_SIZE);
            selected = [];
            notice = null;
          }}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!idle || last >= page.total}
          class="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
          onclick={() => {
            offset += PAGE_SIZE;
            selected = [];
            notice = null;
          }}
        >
          Next
        </button>
      {/if}
      <button
        type="button"
        disabled={busy}
        class="rounded-md px-4 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700"
        onclick={close}
      >
        Close
      </button>
      {#if picked.length > 0}
        <button
          type="button"
          disabled={!idle}
          class="rounded-md border border-slate-300 px-4 py-1.5 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
          onclick={dismissPicked}
        >
          {dismissing ? "Dismissing…" : `Dismiss selected (${picked.length})`}
        </button>
        <button
          type="button"
          disabled={!idle}
          class="rounded-md bg-[#E6CEE3] px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-[#d4b5cf] disabled:opacity-50 dark:bg-[#BB7FB5] dark:text-white dark:hover:bg-[#cfa2c9]"
          onclick={() => review(picked)}
        >
          {busy && !dismissing
            ? "Checking…"
            : `Merge selected (${picked.length})`}
        </button>
      {/if}
    {/if}
  {/snippet}
</Modal>
