// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

// The server accepts at most 500 targets per bulk check.
const CHECK_CAP = 500;

/**
 * The caller's per-target state, such as favorites or ratings, loaded through
 * a bulk check endpoint. Loads requested in the same tick share one check.
 *
 * The server also pushes changes as they happen ({@link set}), and a pushed
 * value wins over the answer of a check sent before it. When pushes may have
 * been missed ({@link markStale}), every state is checked again before it is
 * trusted, and the targets on screen ({@link watch}) are checked right away.
 */
export function createTargetStates<T>(
  check: (targetIds: string[]) => Promise<Record<string, T>>,
) {
  const states = $state<Record<string, T>>({});
  const loadingIds = $state<Record<string, boolean>>({});
  const savingIds = $state<Record<string, boolean>>({});

  // Raised by markStale. A state, or a check answer, from an earlier
  // generation is stale.
  let generation = 0;
  const stateGeneration = new Map<string, number>();
  // Raised by each change made outside a check, so the answer of a check
  // sent before it doesn't undo it.
  const versions = new Map<string, number>();
  const watchers = new Map<string, number>();

  const pending = new Map<string, Promise<T>>();
  let batch:
    | { ids: string[]; response: Promise<Record<string, T>> }
    | undefined;

  function isFresh(targetId: string) {
    return targetId in states && stateGeneration.get(targetId) === generation;
  }

  function store(targetId: string, value: T) {
    states[targetId] = value;
    stateGeneration.set(targetId, generation);
  }

  function bump(targetId: string) {
    const version = (versions.get(targetId) ?? 0) + 1;
    versions.set(targetId, version);
    return version;
  }

  function load(targetId: string): Promise<T> {
    if (isFresh(targetId)) return Promise.resolve(states[targetId]);

    const existing = pending.get(targetId);
    if (existing) return existing;

    if (!batch) {
      const ids: string[] = [];
      const response = Promise.resolve().then(() => {
        if (batch?.ids === ids) batch = undefined;
        return check(ids);
      });
      batch = { ids, response };
    }

    const { ids, response } = batch;
    ids.push(targetId);
    if (ids.length === CHECK_CAP) batch = undefined;

    const sentIn = generation;
    const version = versions.get(targetId) ?? 0;
    // A stale state stays on show while it is checked again.
    if (!(targetId in states)) loadingIds[targetId] = true;
    const request: Promise<T> = response
      .then((res) => {
        if (!(targetId in res))
          throw new Error(`Missing state for ${targetId}`);
        if (
          sentIn === generation &&
          (versions.get(targetId) ?? 0) === version
        ) {
          store(targetId, res[targetId]);
        }
        return isFresh(targetId) ? { value: states[targetId] } : null;
      })
      .finally(() => {
        loadingIds[targetId] = false;
        if (pending.get(targetId) === request) pending.delete(targetId);
      })
      // Pushes may have been missed while the check was out, so ask again.
      .then((fresh) => (fresh ? fresh.value : load(targetId)));
    pending.set(targetId, request);
    return request;
  }

  /** Takes a state the server pushed. */
  function set(targetId: string, value: T) {
    bump(targetId);
    store(targetId, value);
  }

  /** Checks every state again before trusting it, starting with those on screen. */
  function markStale() {
    generation++;
    for (const targetId of watchers.keys()) load(targetId).catch(() => {});
  }

  /** Loads a target shown on screen and keeps it current until the returned cleanup. */
  function watch(targetId: string): () => void {
    watchers.set(targetId, (watchers.get(targetId) ?? 0) + 1);
    load(targetId).catch(() => {});
    return () => {
      const count = (watchers.get(targetId) ?? 1) - 1;
      if (count > 0) watchers.set(targetId, count);
      else watchers.delete(targetId);
    };
  }

  /**
   * Shows `next` at once, restoring the previous state if `save` fails and
   * nothing has changed it since.
   */
  async function update(
    targetId: string,
    next: T,
    save: () => Promise<void>,
  ): Promise<void> {
    const current = await load(targetId);
    const version = bump(targetId);
    store(targetId, next);
    savingIds[targetId] = true;
    try {
      await save();
    } catch (err) {
      if (versions.get(targetId) === version) store(targetId, current);
      throw err;
    } finally {
      savingIds[targetId] = false;
    }
  }

  return {
    get: (targetId: string): T | undefined => states[targetId],
    isLoading: (targetId: string): boolean => loadingIds[targetId] ?? false,
    isSaving: (targetId: string): boolean => savingIds[targetId] ?? false,
    load,
    watch,
    set,
    markStale,
    update,
  };
}
