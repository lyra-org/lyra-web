// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

import { fetchLibrarySyncStatus, fetchMergeSuggestions } from "./api";
import { getAuth } from "./auth.svelte.ts";
import { catalogRevision } from "./catalog.svelte.ts";

// How many undismissed merge suggestions each library holds, for the badge on
// its Merge suggestions button. The server reads them from the whole library
// at every request, so a count is kept until something may have changed it:
// a catalog change, or a run of the library finishing. A run can finish
// with no page here following the sync events, so each `ensure` asks for the
// library's latest run, which is cheap, before trusting a kept count.

interface Count {
  total: number;
  // The catalog revision it was read at; a later one may have changed it.
  revision: number;
  // The library's latest run as read before the count, or null if unknown.
  run: string | null;
}

let counts = $state<Record<string, Count>>({});
let stale = new Set<string>();
const loading = new Set<string>();
// Bumped by `invalidate`, so that a read it overtakes doesn't count as fresh.
let invalidations = 0;
// Bumped by `clear`, so that a read started before it lands nowhere.
let generation = 0;

function fresh(libraryId: string): boolean {
  const count = counts[libraryId];
  return (
    count != null &&
    count.revision === catalogRevision() &&
    !stale.has(libraryId)
  );
}

// A count read later than the kept one keeps its run: one that finished in
// between only costs another read.
function track(
  libraryId: string,
  total: number,
  revision = catalogRevision(),
  run = counts[libraryId]?.run ?? null,
) {
  stale.delete(libraryId);
  counts[libraryId] = { total, revision, run };
}

// What tells one run, and its state, from another.
async function latestRun(libraryId: string): Promise<string | null> {
  try {
    const { run } = await fetchLibrarySyncStatus(libraryId);
    return `${run.id ?? ""}/${run.status}/${run.finished_at ?? ""}`;
  } catch {
    return null;
  }
}

// Reads the count unless the kept one still holds, or a read is under way.
async function ensure(libraryId: string) {
  if (!getAuth().hasPermission("manage_metadata")) return;
  if (loading.has(libraryId)) return;
  const current = generation;
  // A change landing during the read may already be in it, or not.
  const revision = catalogRevision();
  const invalidated = invalidations;
  const kept = fresh(libraryId) ? counts[libraryId].run : undefined;
  loading.add(libraryId);
  let overtaken = false;
  try {
    // Read first, so that a run finishing during the count's read only
    // costs another.
    const run = await latestRun(libraryId);
    if (current !== generation) return;
    // Without the run to compare, the kept count stands.
    if (kept !== undefined && (run == null || run === kept)) {
      if (fresh(libraryId)) return;
    }
    // The server reads at least one item; only `total` is wanted.
    const page = await fetchMergeSuggestions({ libraryId, limit: 1 });
    if (current !== generation) return;
    if (invalidated === invalidations) {
      track(libraryId, page.total, revision, run);
    } else {
      // Show it for now, and read again.
      counts[libraryId] = { total: page.total, revision: -1, run: null };
      overtaken = true;
    }
  } catch {
    // The badge is a hint; the dialog reports load errors.
  } finally {
    if (current === generation) loading.delete(libraryId);
  }
  if (overtaken) await ensure(libraryId);
}

function invalidate(libraryId: string) {
  invalidations += 1;
  stale.add(libraryId);
}

function clear() {
  generation += 1;
  counts = {};
  stale = new Set();
  loading.clear();
}

// Keeps a fresh count across a catalog change it already follows, as the
// dialog's own merges.
function carry(libraryId: string, change: () => void) {
  const kept = fresh(libraryId) ? counts[libraryId].total : null;
  change();
  if (kept != null) track(libraryId, kept);
}

export function getMergeSuggestionCounts() {
  return {
    // The kept count, shown until a new read replaces it, or null before
    // the first.
    count(libraryId: string): number | null {
      return counts[libraryId]?.total ?? null;
    },
    ensure,
    track,
    carry,
    invalidate,
    clear,
  };
}
