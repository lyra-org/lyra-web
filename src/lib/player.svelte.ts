// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

import type {
  ForwardedCommand,
  PlaybackState,
  PlaybackUrlResponse,
  QueueResponse,
  QueueSnapshot,
  TrackResponse,
} from "./types";
import {
  ApiError,
  coverUrl,
  createPlayback,
  createPlaybackUrl,
  fetchPlayback,
  fetchPlaybackQueue,
  fetchTrackDetail,
  replacePlaybackQueue,
  reportLeftPlay,
  reportPlaybackProgress,
} from "./api";
import { onForwardedCommand, sendHandoff } from "./ws.svelte.ts";
import { browserPlaybackOptions } from "./playbackFormats";

export interface PlaybackContext {
  tracks: TrackResponse[];
  title: string;
  coverUrl: string | null;
  coverBlurhash: string | null;
  trackArtistNames: Record<string, string>;
  // The cover follows the current track, as for a queue taken over from
  // another device.
  coverFromTrack?: boolean;
}

export interface QueuedItem {
  track: TrackResponse;
  context: PlaybackContext;
}

export type UpNextSource = "queue" | "context";

export interface UpNextItem {
  track: TrackResponse;
  context: PlaybackContext;
  source: UpNextSource;
}

let currentTrack = $state<TrackResponse | null>(null);
let playbackContext = $state<PlaybackContext | null>(null);
let playing = $state(false);
let currentTime = $state(0);
let duration = $state(0);
let loading = $state(false);
let volume = $state(1);
let shuffle = $state(false);
let shuffledIds = $state<string[]>([]);
let queue = $state<QueuedItem[]>([]);
let skippedUpNextIds = $state<Set<string>>(new Set());
// Why the last track didn't play. It can outlive the player bar, which goes
// when nothing is left to play.
let notice = $state<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
// The server playback this browser drives. It is kept across tracks and
// queue changes, which replace its queue.
let playbackId: string | null = null;
let playbackQueueRevision = 0;
// The current play of the current track; null once it has ended.
let playId: string | null = null;
let reportIntervalId: ReturnType<typeof setInterval> | null = null;
let queueSyncTimer: ReturnType<typeof setTimeout> | null = null;
let handingOff = false;
// Set when the queue changed here since the server last got it.
let queueDirty = false;
// The play this tab left before a reload, shown paused where it was. Nothing
// streams or reports for it until it plays.
let restored = $state<{ playId: string | null; positionMs: number } | null>(
  null,
);
let restoredStart: Promise<void> | null = null;
let restoreStarted = false;
// The restored playback as the server had it, until this tab plays on from
// it. Another tab can take it meanwhile, as a duplicated tab can.
let unclaimed: {
  playbackId: string;
  playId: string | null;
  revision: number;
} | null = null;
// The restored context, whose tracks other than `loadedId` are placeholders
// until they're needed.
let unfilled: { context: PlaybackContext; loadedId: string } | null = null;
// Server writes run one at a time so each sees the revision the last left.
let serverWrites: Promise<unknown> = Promise.resolve();

// Shuffles the tracks, moving the tracks of a chain as one run in chain order.
// `headId` plays first, then the rest of its chain; the chain's earlier tracks
// shuffle as a run of their own.
function shuffleTracksFrom(
  tracks: TrackResponse[],
  headId: string | null,
): string[] {
  const runs = new Map<string, TrackResponse[]>();
  const seen = new Set<string>();
  for (const track of tracks) {
    if (!track.id || seen.has(track.id)) continue;
    seen.add(track.id);
    const key = track.chain ? `chain:${track.chain.id}` : `track:${track.id}`;
    const run = runs.get(key);
    if (run) run.push(track);
    else runs.set(key, [track]);
  }

  let head: string[] = [];
  const rest: string[][] = [];
  for (const run of runs.values()) {
    run.sort((a, b) => (a.chain?.position ?? 0) - (b.chain?.position ?? 0));
    const ids = run.map((t) => t.id);
    const at = headId ? ids.indexOf(headId) : -1;
    if (at < 0) {
      rest.push(ids);
      continue;
    }
    head = ids.slice(at);
    if (at > 0) rest.push(ids.slice(0, at));
  }
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [...head, ...rest.flat()];
}

export const UNAVAILABLE_HINT =
  "A sync found this track's file missing, or no longer holding it, so it can't play.";

// Whether a sync found the track's files gone, or changed and no longer
// holding it, so that playing it can't work.
export function isUnavailable(track: TrackResponse): boolean {
  return track.available === false;
}

function isSkipped(track: TrackResponse): boolean {
  return !!track.id && skippedUpNextIds.has(track.id);
}

function contextUpcomingTracks(): TrackResponse[] {
  if (!currentTrack?.id || !playbackContext) return [];

  if (shuffle && shuffledIds.length > 0) {
    const idx = shuffledIds.indexOf(currentTrack.id);
    if (idx < 0) return [];
    const upcoming: TrackResponse[] = [];
    for (let i = idx + 1; i < shuffledIds.length; i++) {
      const id = shuffledIds[i];
      if (skippedUpNextIds.has(id)) continue;
      const track = playbackContext.tracks.find((t) => t.id === id);
      if (track && !isUnavailable(track)) upcoming.push(track);
    }
    return upcoming;
  }

  const currentId = currentTrack.id;
  const idx = playbackContext.tracks.findIndex((t) => t.id === currentId);
  if (idx < 0) return [];
  return playbackContext.tracks
    .slice(idx + 1)
    .filter((t) => !isSkipped(t) && !isUnavailable(t));
}

function getUpNext(): UpNextItem[] {
  const items: UpNextItem[] = [];
  for (const item of queue) {
    items.push({
      track: item.track,
      context: item.context,
      source: "queue",
    });
  }
  const context = playbackContext;
  if (context) {
    for (const track of contextUpcomingTracks()) {
      items.push({ track, context, source: "context" });
    }
  }
  return items;
}

function previousContextTrack(): TrackResponse | null {
  if (!currentTrack || !playbackContext) return null;
  const { tracks } = playbackContext;
  const order =
    shuffle && shuffledIds.length > 0 ? shuffledIds : tracks.map((t) => t.id);
  for (let i = order.indexOf(currentTrack.id) - 1; i >= 0; i--) {
    const track = tracks.find((t) => t.id === order[i]);
    if (track && !isUnavailable(track)) return track;
  }
  return null;
}

const NOTICE_MS = 6_000;

function showNotice(message: string) {
  notice = message;
  if (noticeTimer != null) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(dismissNotice, NOTICE_MS);
}

function dismissNotice() {
  notice = null;
  if (noticeTimer != null) clearTimeout(noticeTimer);
  noticeTimer = null;
}

function unavailableNotice(track: TrackResponse): string {
  return `${track.title ? `“${track.title}”` : "This track"} can't play: a sync found its file missing, or no longer holding it.`;
}

// Learned from the server, so the rest of this queue passes over the track.
function markUnavailable(id: string) {
  queue = queue.filter((item) => item.track.id !== id);
  if (!playbackContext) return;
  playbackContext.tracks = playbackContext.tracks.map((t) =>
    t.id === id ? { ...t, available: false } : t,
  );
}

// `track` took over `removedId`'s file, and `removedId` is gone. Its audio
// keeps playing if it is the current track.
function trackRemapped(track: TrackResponse, removedId: string) {
  const merged = (t: TrackResponse) =>
    t.id === track.id ? { ...t, ...track } : t;
  queue = queue
    .filter((item) => item.track.id !== removedId)
    .map((item) => ({ ...item, track: merged(item.track) }));
  if (!playbackContext) return;
  playbackContext.tracks = playbackContext.tracks
    .filter((t) => t.id !== removedId || t.id === currentTrack?.id)
    .map(merged);
}

const PLAYING_REPORT_MS = 10_000;
const PAUSED_REPORT_MS = 30_000;

const audio = new Audio();

// The stream URL's token lapses at its expiry, or once unused for its idle
// time, after which the browser's next request for more of the track fails.
let streamExpiresAt = 0;
let streamIdleMs = 0;
// When the stream last stopped playing; null while it plays.
let streamIdleSince: number | null = null;
// When the current play last reloaded its stream after a failure.
let streamReloadedAt = 0;
const STREAM_LAPSE_MARGIN_MS = 30_000;
// A fresh token can't lapse this soon, so a failure this soon after a reload
// isn't one that another reload fixes.
const STREAM_RELOAD_COOLDOWN_MS = 30_000;

function useStream(url: PlaybackUrlResponse) {
  if (!url.stream_url) {
    throw new Error("No playable audio stream available");
  }
  audio.src = url.stream_url;
  streamExpiresAt = Date.parse(url.expires_at);
  streamIdleMs = url.idle_expires_after_seconds * 1000;
  streamIdleSince = Date.now();
}

function streamMayHaveLapsed(): boolean {
  const soon = Date.now() + STREAM_LAPSE_MARGIN_MS;
  return (
    soon >= streamExpiresAt ||
    (streamIdleSince != null && soon - streamIdleSince >= streamIdleMs)
  );
}

const PLAY_ID_ALPHABET =
  "_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Each play of a track, including a repeat, needs its own id so the server
// counts it as at most one listen. Generated like the server's nanoid ids.
function makePlayId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(21));
  return Array.from(bytes, (b) => PLAY_ID_ALPHABET[b & 63]).join("");
}

// The server's queue: tracks already played from the context, the current
// track, then everything up next. Capped to the server's limit.
const QUEUE_CAP = 1_000;
const QUEUE_HISTORY_CAP = 100;

function queueSnapshot(): QueueSnapshot | null {
  if (!currentTrack?.id || !playbackContext) return null;
  const contextIds = playbackContext.tracks
    .map((t) => t.id)
    .filter((id) => !!id);
  const shuffled = shuffle && shuffledIds.length > 0;
  const order = shuffled ? shuffledIds : contextIds;
  const idx = order.indexOf(currentTrack.id);
  const history = idx > 0 ? order.slice(0, idx).slice(-QUEUE_HISTORY_CAP) : [];
  const upNext = getUpNext().map((item) => item.track.id);
  const trackIds = [...history, currentTrack.id, ...upNext].slice(0, QUEUE_CAP);
  return {
    track_ids: trackIds,
    current_index: history.length,
    repeat_mode: "none",
    unshuffled_track_ids: shuffled
      ? unshuffledOrder(trackIds, contextIds, currentTrack.id)
      : null,
  };
}

// `trackIds`, each as many times, in the order turning shuffle off plays
// them: the context's own order, with the queued tracks after the current one.
function unshuffledOrder(
  trackIds: string[],
  contextIds: string[],
  currentId: string,
): string[] {
  const left = new Map<string, number>();
  for (const id of trackIds) left.set(id, (left.get(id) ?? 0) + 1);
  const at = contextIds.indexOf(currentId);
  const order = [
    ...contextIds.slice(0, at + 1),
    ...queue.map((item) => item.track.id),
    ...contextIds.slice(at + 1),
    // Any not placed above, such as a current track outside its context,
    // keep their play order.
    ...trackIds,
  ];
  const ids: string[] = [];
  for (const id of order) {
    const count = left.get(id) ?? 0;
    if (count === 0) continue;
    left.set(id, count - 1);
    ids.push(id);
  }
  return ids;
}

// This tab's playback outlives a reload, which restores it, but not the tab.
const STORED_PLAYBACK_KEY = "lyra.playback";

function storedPlaybackId(): string | null {
  try {
    return sessionStorage.getItem(STORED_PLAYBACK_KEY);
  } catch {
    return null;
  }
}

// Forgets `id` unless the tab has moved on to another playback since.
function forgetPlayback(id: string) {
  if (storedPlaybackId() === id) rememberPlayback(null);
}

function rememberPlayback(id: string | null) {
  try {
    if (id == null) sessionStorage.removeItem(STORED_PLAYBACK_KEY);
    else sessionStorage.setItem(STORED_PLAYBACK_KEY, id);
  } catch {
    // Without storage a reload starts with nothing.
  }
}

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = serverWrites.then(task, task);
  serverWrites = run.catch(() => {});
  return run;
}

// Replaces the playback's queue, retrying once against the latest revision.
async function writeQueue(id: string, snapshot: QueueSnapshot) {
  let response: QueueResponse;
  try {
    response = await replacePlaybackQueue(id, playbackQueueRevision, snapshot);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 409)) throw e;
    const latest = await fetchPlayback(id);
    if (latest.queue_revision == null) throw e;
    response = await replacePlaybackQueue(id, latest.queue_revision, snapshot);
  }
  if (playbackId === id) playbackQueueRevision = response.revision;
}

function syncQueueSoon() {
  queueDirty = true;
  if (queueSyncTimer != null) clearTimeout(queueSyncTimer);
  queueSyncTimer = setTimeout(() => {
    queueSyncTimer = null;
    syncQueue();
  }, 300);
}

function syncQueue(): Promise<void> {
  if (queueSyncTimer != null) {
    clearTimeout(queueSyncTimer);
    queueSyncTimer = null;
  }
  return serialize(async () => {
    const id = playbackId;
    const snapshot = queueSnapshot();
    if (!queueDirty || id == null || snapshot == null || playId == null) {
      return;
    }
    queueDirty = false;
    await writeQueue(id, snapshot).catch((e) =>
      console.error("Updating the queue failed:", e),
    );
  });
}

// Points the server at the current track: reuses this browser's playback,
// adopts one handed to it, or creates one when there is none to reuse.
async function bindCurrentTrack(
  track: TrackResponse,
  trackPlayId: string,
  adopt?: { playbackId: string; revision: number },
) {
  const claim = unclaimed;
  unclaimed = null;
  if (adopt) {
    playbackId = adopt.playbackId;
    playbackQueueRevision = adopt.revision;
    rememberPlayback(playbackId);
    return;
  }
  if (claim && playbackId === claim.playbackId && !(await isLeft(claim))) {
    playbackId = null;
  }
  const snapshot = queueSnapshot();
  if (snapshot == null) return;
  queueDirty = false;
  // A stop meanwhile leaves the tab nothing to come back to.
  const current = () => playId === trackPlayId;
  if (playbackId != null) {
    try {
      await writeQueue(playbackId, snapshot);
      if (current()) rememberPlayback(playbackId);
      return;
    } catch {
      // Gone or no longer ours; start a new one.
      playbackId = null;
    }
  }
  const pb = await createPlayback(snapshot, trackPlayId, track.duration_ms);
  if (pb.queue_revision == null) {
    throw new Error("Started playback has no server-managed queue");
  }
  playbackId = pb.id;
  playbackQueueRevision = pb.queue_revision;
  if (current()) rememberPlayback(playbackId);
}

// Reports the current play. Values are taken now; the revision when sent.
function reportProgress(
  state: PlaybackState,
  handoffToken?: string,
): Promise<void> {
  const id = playbackId;
  const trackId = currentTrack?.id;
  const play = playId;
  if (id == null || !trackId || play == null) return Promise.resolve();
  const positionMs = Math.round(audio.currentTime * 1000);
  const durationMs = Number.isFinite(audio.duration)
    ? Math.round(audio.duration * 1000)
    : undefined;
  const report = serialize(() =>
    reportPlaybackProgress(id, {
      queueRevision: playbackQueueRevision,
      trackId,
      playId: play,
      positionMs,
      state,
      durationMs,
      handoffToken,
    }),
  );
  // A handoff fails when its report does; other reports are best effort.
  return handoffToken
    ? report.then(() => {})
    : report.then(
        () => {},
        () => {},
      );
}

function startReportInterval() {
  stopReportInterval();
  const ms = audio.paused ? PAUSED_REPORT_MS : PLAYING_REPORT_MS;
  const state = audio.paused ? "paused" : "playing";
  reportIntervalId = setInterval(() => reportProgress(state), ms);
}

function stopReportInterval() {
  if (reportIntervalId != null) {
    clearInterval(reportIntervalId);
    reportIntervalId = null;
  }
}

audio.addEventListener("timeupdate", () => {
  currentTime = audio.currentTime;
});

audio.addEventListener("loadedmetadata", () => {
  // audio.duration can be Infinity / NaN for streams without a known length;
  // keep the optimistic duration we set from track.duration_ms in that case.
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    duration = audio.duration;
  }
});

// While a track is starting, playTrackInternal reports for it instead.
audio.addEventListener("play", () => {
  const wasPlaying = playing;
  playing = true;
  streamIdleSince = null;
  if (!loading && !wasPlaying && playbackId != null && !handingOff) {
    reportProgress("playing");
    startReportInterval();
  }
});

audio.addEventListener("pause", () => {
  playing = false;
  streamIdleSince = Date.now();
  if (loading || handingOff) return;
  reportProgress("paused");
  if (playbackId != null) {
    startReportInterval();
  }
});

// The server pauses a play once this page's connection closes, where the
// last report left it, so a reload would go back to that report.
window.addEventListener("pagehide", () => {
  const id = playbackId;
  const trackId = currentTrack?.id;
  if (id == null || !trackId || playId == null) return;
  if (loading || handingOff || audio.paused) return;
  reportLeftPlay(id, {
    queueRevision: playbackQueueRevision,
    trackId,
    playId,
    positionMs: Math.round(audio.currentTime * 1000),
    durationMs: Number.isFinite(audio.duration)
      ? Math.round(audio.duration * 1000)
      : undefined,
  });
});

// A track that fails while starting is handled where it starts.
audio.addEventListener("error", () => {
  if (loading || handingOff || playId == null) return;
  if (!audio.hasAttribute("src")) return;
  if (audio.error?.code === MediaError.MEDIA_ERR_ABORTED) return;
  if (Date.now() - streamReloadedAt < STREAM_RELOAD_COOLDOWN_MS) {
    stopOnStreamFailure();
    return;
  }
  reloadStream(playing);
});

audio.addEventListener("ended", () => {
  stopReportInterval();
  reportProgress("completed");
  // The play is over, so moving on doesn't report it stopped.
  playId = null;
  nextTrack();
});

// A seek before the stream's metadata loads may be dropped.
function seekOnceLoaded(seconds: number): Promise<void> {
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
    audio.currentTime = seconds;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const done = () => {
      audio.removeEventListener("loadedmetadata", done);
      audio.removeEventListener("error", failed);
      audio.currentTime = seconds;
      resolve();
    };
    const failed = () => {
      audio.removeEventListener("loadedmetadata", done);
      audio.removeEventListener("error", failed);
      reject(new Error("The stream failed to load"));
    };
    audio.addEventListener("loadedmetadata", done);
    audio.addEventListener("error", failed);
  });
}

interface StartOptions {
  positionMs?: number;
  autoplay?: boolean;
  playId?: string;
  // A playback another device handed this browser.
  adopt?: { playbackId: string; revision: number };
  handoffToken?: string;
}

async function playTrackInternal(
  track: TrackResponse,
  context: PlaybackContext,
  options: StartOptions = {},
) {
  if (!track.id) return;

  restored = null;
  stopReportInterval();
  if (playId != null) reportProgress("stopped");

  const previousContext = playbackContext;
  currentTrack = track;
  playbackContext = context;
  fillUnfilled();
  if (previousContext !== context) {
    skippedUpNextIds = new Set();
  }
  loading = true;
  if (track.duration_ms) {
    duration = track.duration_ms / 1000;
  }
  const trackPlayId = options.playId ?? makePlayId();
  playId = trackPlayId;
  let started = false;

  try {
    const [playbackUrl] = await Promise.all([
      createPlaybackUrl(track.id, browserPlaybackOptions()),
      serialize(() => bindCurrentTrack(track, trackPlayId, options.adopt)),
    ]);
    if (playId !== trackPlayId) return;
    useStream(playbackUrl);
    streamReloadedAt = 0;
    if (options.positionMs) await seekOnceLoaded(options.positionMs / 1000);
    if (playId !== trackPlayId) return;
    if (options.autoplay !== false) {
      try {
        await audio.play();
        started = true;
      } catch (e) {
        // A tab the user hasn't interacted with may not autoplay; it takes
        // the playback over paused instead.
        if (!(e instanceof DOMException && e.name === "NotAllowedError")) {
          throw e;
        }
      }
    }
    if (playId !== trackPlayId) return;
    playing = started;
    await reportProgress(started ? "playing" : "paused", options.handoffToken);
    startReportInterval();
  } catch (e) {
    console.error("Playback failed:", e);
    if (playId === trackPlayId && !started) abandonStart(track, e, options);
  } finally {
    if (playId === trackPlayId) loading = false;
  }
}

// Leaves nothing playing, since the bar already shows `track`. A track the
// server can't play is passed over, unless it was to start paused or to
// complete a handoff, which the next track couldn't.
function abandonStart(
  track: TrackResponse,
  error: unknown,
  options: StartOptions,
) {
  playId = null;
  loading = false;
  playing = false;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();

  const unplayable =
    error instanceof ApiError && (error.status === 410 || error.status === 404);
  if (!unplayable) {
    showNotice(
      `${track.title ? `“${track.title}”` : "This track"} failed to play.`,
    );
    return;
  }
  showNotice(unavailableNotice(track));
  markUnavailable(track.id);
  if (options.autoplay !== false && !options.handoffToken) nextTrack();
}

// Continues the current play from where it is on a fresh stream URL, as one
// that failed or lapsed can't fetch the rest of the track.
async function reloadStream(resumePlaying: boolean) {
  const track = currentTrack;
  const trackPlayId = playId;
  if (!track?.id || trackPlayId == null || loading) return;

  const position = audio.currentTime;
  stopReportInterval();
  loading = true;
  streamReloadedAt = Date.now();
  let started = false;
  try {
    const playbackUrl = await createPlaybackUrl(
      track.id,
      browserPlaybackOptions(),
    );
    if (playId !== trackPlayId) return;
    useStream(playbackUrl);
    await seekOnceLoaded(position);
    if (playId !== trackPlayId) return;
    if (resumePlaying) {
      await audio.play();
      started = true;
    }
  } catch (e) {
    console.error("Reloading the stream failed:", e);
    if (playId === trackPlayId) stopOnStreamFailure();
    return;
  } finally {
    if (playId === trackPlayId) loading = false;
  }
  playing = started;
  if (started) reportProgress("playing");
  startReportInterval();
}

// Pauses where the stream gave out. Resuming reloads it.
function stopOnStreamFailure() {
  const track = currentTrack;
  loading = false;
  playing = false;
  // Pausing reports itself.
  if (!audio.paused) {
    audio.pause();
  } else {
    reportProgress("paused");
    startReportInterval();
  }
  showNotice(
    `${track?.title ? `“${track.title}”` : "This track"} stopped playing.`,
  );
}

async function playTrack(track: TrackResponse, context: PlaybackContext) {
  if (isUnavailable(track)) {
    showNotice(unavailableNotice(track));
    return;
  }
  skippedUpNextIds = new Set();
  if (shuffle && track.id) {
    shuffledIds = shuffleTracksFrom(context.tracks, track.id);
  }
  await playTrackInternal(track, context);
}

function toggleShuffle() {
  shuffle = !shuffle;
  if (shuffle && playbackContext) {
    shuffledIds = shuffleTracksFrom(
      playbackContext.tracks,
      currentTrack?.id ?? null,
    );
  } else {
    shuffledIds = [];
  }
  syncQueueSoon();
}

function togglePlayback() {
  if (audio.paused) {
    resume();
  } else {
    audio.pause();
  }
}

// A track that failed to start has no audio to resume, so it starts again.
function resume() {
  if (!currentTrack) return;
  if (restored) {
    restoredStart ??= startRestored().finally(() => (restoredStart = null));
  } else if (!audio.hasAttribute("src")) {
    if (playbackContext) playTrackInternal(currentTrack, playbackContext);
  } else if (audio.error || streamMayHaveLapsed()) {
    reloadStream(true);
  } else {
    audio.play();
  }
}

function pause() {
  if (currentTrack) audio.pause();
}

// Plays the up-next item at `index`, passing over everything before it.
function playFromUpNext(index: number): boolean {
  const item = getUpNext()[index];
  if (!item) return false;
  if (item.source === "queue") {
    queue = queue.slice(index + 1);
    if (shuffle && item.track.id) {
      shuffledIds = shuffleTracksFrom(item.context.tracks, item.track.id);
    }
  } else {
    queue = [];
  }
  playTrackInternal(item.track, item.context);
  return true;
}

function nextTrack() {
  if (!playFromUpNext(0)) stop();
}

function addToQueue(track: TrackResponse, context: PlaybackContext) {
  if (!track.id) return;
  if (isUnavailable(track)) {
    showNotice(unavailableNotice(track));
    return;
  }
  if (currentTrack == null) {
    playTrack(track, context);
    return;
  }
  queue = [...queue, { track, context }];
  syncQueueSoon();
}

function removeFromQueue(index: number) {
  queue = queue.filter((_, i) => i !== index);
  syncQueueSoon();
}

function removeFromUpNext(index: number) {
  if (index < queue.length) {
    removeFromQueue(index);
    return;
  }
  const item = getUpNext()[index];
  if (item?.source === "context" && item.track.id) {
    skippedUpNextIds = new Set([...skippedUpNextIds, item.track.id]);
    syncQueueSoon();
  }
}

function clearQueue() {
  queue = [];
  syncQueueSoon();
}

function clearUpNext() {
  queue = [];
  if (!playbackContext) return;
  const skipped = new Set(skippedUpNextIds);
  for (const track of playbackContext.tracks) {
    if (track.id && track.id !== currentTrack?.id) {
      skipped.add(track.id);
    }
  }
  skippedUpNextIds = skipped;
  syncQueueSoon();
}

function prevTrack() {
  const prev = previousContextTrack();
  if (prev && playbackContext) playTrackInternal(prev, playbackContext);
}

// Resolves once the server has the final "stopped" report. The playback
// stays with this browser to hold whatever plays next.
function stop(): Promise<void> {
  stopReportInterval();
  const report = playId != null ? reportProgress("stopped") : Promise.resolve();
  clearLocal();
  rememberPlayback(null);
  return report;
}

// Clears what this browser plays without reporting it.
function clearLocal() {
  stopReportInterval();
  if (queueSyncTimer != null) {
    clearTimeout(queueSyncTimer);
    queueSyncTimer = null;
  }
  playId = null;
  restored = null;
  unclaimed = null;
  unfilled = null;
  loading = false;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  currentTrack = null;
  playbackContext = null;
  playing = false;
  currentTime = 0;
  duration = 0;
  shuffledIds = [];
  queue = [];
  skippedUpNextIds = new Set();
}

// Hands the playback to another of the user's devices. Resolves once that
// device has taken it over, then stops playing here; throws when it didn't.
async function handOffTo(target: string): Promise<void> {
  if (handingOff) throw new Error("Playback is already moving");
  if (!currentTrack || playId == null || loading) {
    throw new Error("Nothing is playing here");
  }
  handingOff = true;
  try {
    await syncQueue();
    stopReportInterval();
    // The server hands over the play it last heard about.
    await reportProgress(audio.paused ? "paused" : "playing");
    const id = playbackId;
    if (id == null) throw new Error("Playback isn't ready yet");
    const response = await sendHandoff(target, id, playbackQueueRevision);
    if (response.status !== "ok") {
      throw new Error(response.error ?? "The device didn't take over playback");
    }
    // The playback is the target's now; a fresh one holds the next play here.
    playbackId = null;
    rememberPlayback(null);
    clearLocal();
  } catch (e) {
    if (playId != null) startReportInterval();
    throw e;
  } finally {
    handingOff = false;
  }
}

function placeholderTrack(id: string): TrackResponse {
  return { id, title: "" };
}

function artistNamesOf(track: TrackResponse): string {
  return (track.artists ?? []).map((a) => a.name).join(", ");
}

// Loads the tracks of a queue taken from another device a few at a time.
async function fillContextTracks(context: PlaybackContext, loadedId: string) {
  const pending = context.tracks
    .map((t, i) => ({ id: t.id, i }))
    .filter(({ id }) => id !== loadedId);
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      if (playbackContext !== context) return;
      try {
        const track = await fetchTrackDetail(next.id);
        if (playbackContext !== context) return;
        context.tracks[next.i] = track;
        context.trackArtistNames[track.id] = artistNamesOf(track);
        // A placeholder can start playing before its details arrive.
        if (currentTrack?.id === track.id && !currentTrack.title) {
          currentTrack = track;
        }
      } catch {
        // The row keeps its placeholder.
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

// Loads the restored context's tracks while it is still the one playing.
function fillUnfilled() {
  const pending = unfilled;
  unfilled = null;
  if (pending && playbackContext === pending.context) {
    fillContextTracks(pending.context, pending.loadedId);
  }
}

// A server queue as this browser plays it: its current track loaded, the
// others placeholders until filled.
async function contextOfQueue(snapshot: QueueSnapshot) {
  // A track queued twice would confuse the up-next order, so keep one: the
  // current track where the queue plays it, any other its first time.
  const currentId = snapshot.track_ids[snapshot.current_index];
  const ids = snapshot.track_ids.filter((id, i) =>
    id === currentId
      ? i === snapshot.current_index
      : snapshot.track_ids.indexOf(id) === i,
  );
  // A shuffled queue's context keeps the order turning shuffle off returns to.
  const unshuffled = snapshot.unshuffled_track_ids;
  const contextIds = unshuffled ? [...new Set(unshuffled)] : ids;
  const current = await fetchTrackDetail(currentId);
  const context: PlaybackContext = {
    tracks: contextIds.map((id) =>
      id === currentId ? current : placeholderTrack(id),
    ),
    title: "",
    coverUrl: null,
    coverBlurhash: null,
    trackArtistNames: { [current.id]: artistNamesOf(current) },
    coverFromTrack: true,
  };
  return { current, context, shuffledIds: unshuffled ? ids : null };
}

// Plays a server queue here, from `positionMs` of its current track.
async function playQueue(
  snapshot: QueueSnapshot & { revision: number },
  options: StartOptions & { adoptPlayback?: string },
) {
  const loaded = await contextOfQueue(snapshot);
  queue = [];
  skippedUpNextIds = new Set();
  shuffle = loaded.shuffledIds != null;
  shuffledIds = loaded.shuffledIds ?? [];
  await playTrackInternal(loaded.current, loaded.context, {
    ...options,
    adopt: options.adoptPlayback
      ? { playbackId: options.adoptPlayback, revision: snapshot.revision }
      : undefined,
  });
  if (playbackContext) fillContextTracks(playbackContext, loaded.current.id);
}

// The page before a reload may still hold its playback until the server
// sees that page's connection close.
const RESTORE_RETRY_MS = 2_000;

// Shows the queue this tab played before a reload where it was left, paused.
// A queue that was stopped, finished or moved to another device stays gone.
async function restore() {
  if (restoreStarted) return;
  restoreStarted = true;
  const id = storedPlaybackId();
  if (id == null) return;
  try {
    let playback = await fetchPlayback(id, true);
    if (playback.controller != null) {
      await new Promise((resolve) => setTimeout(resolve, RESTORE_RETRY_MS));
      playback = await fetchPlayback(id, true);
    }
    const state = playback.current?.state;
    if (
      playback.controller != null ||
      playback.queue_revision == null ||
      state === "stopped" ||
      state === "completed"
    ) {
      forgetPlayback(id);
      return;
    }
    const snapshot = await fetchPlaybackQueue(id);
    const loaded = await contextOfQueue(snapshot);
    // Something played here meanwhile.
    if (currentTrack != null || playbackId != null) return;
    const sameTrack = playback.current?.track_id === loaded.current.id;
    playbackId = id;
    playbackQueueRevision = snapshot.revision;
    queue = [];
    skippedUpNextIds = new Set();
    shuffle = loaded.shuffledIds != null;
    shuffledIds = loaded.shuffledIds ?? [];
    currentTrack = loaded.current;
    playbackContext = loaded.context;
    unfilled = { context: playbackContext, loadedId: loaded.current.id };
    duration = (loaded.current.duration_ms ?? 0) / 1000;
    currentTime = snapshot.position_ms / 1000;
    // Playing on continues the play, which counts as one listen.
    const continued = sameTrack ? (playback.current?.play_id ?? null) : null;
    restored = { playId: continued, positionMs: snapshot.position_ms };
    unclaimed = {
      playbackId: id,
      playId: continued,
      revision: snapshot.revision,
    };
    // Starting writes the queue, a pruned one included, before any report.
    queueDirty = false;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 409)) {
      forgetPlayback(id);
    } else {
      console.error("Restoring playback failed:", e);
    }
  }
}

// Whether the restored playback is still as this tab left it: no connection
// holds it, and nothing has played it or changed its queue since.
async function isLeft(claim: NonNullable<typeof unclaimed>): Promise<boolean> {
  try {
    const playback = await fetchPlayback(claim.playbackId, true);
    return (
      playback.controller == null &&
      playback.queue_revision === claim.revision &&
      (claim.playId == null || playback.current?.play_id === claim.playId)
    );
  } catch {
    return false;
  }
}

// Plays the restored track on, in its playback unless another tab or device
// took that meanwhile, and then in a playback of this tab's own.
async function startRestored() {
  const r = restored;
  const claim = unclaimed;
  const track = currentTrack;
  const context = playbackContext;
  if (!r || !track || !context) return;
  loading = true;
  const left = claim != null && (await isLeft(claim));
  // Something else started or stopped meanwhile, and took over the player.
  if (restored !== r) return;
  unclaimed = null;
  if (!left) playbackId = null;
  await playTrackInternal(track, context, {
    positionMs: r.positionMs,
    playId: left ? (r.playId ?? undefined) : undefined,
  });
}

// Continues a playback another device handed this browser. Reporting
// progress with the command's token completes the handoff.
async function acceptHandoff(
  cmd: Extract<ForwardedCommand, { action: "handoff_queue" }>,
) {
  try {
    const [snapshot, playback] = await Promise.all([
      fetchPlaybackQueue(cmd.playback_id, cmd.queue_revision),
      fetchPlayback(cmd.playback_id),
    ]);
    await playQueue(snapshot, {
      adoptPlayback: cmd.playback_id,
      playId: cmd.play_id ?? undefined,
      positionMs: playback.current?.effective_position_ms,
      autoplay: playback.current?.state !== "paused",
      handoffToken: cmd.handoff_token,
    });
  } catch (e) {
    console.error("Taking over playback failed:", e);
  }
}

// Plays another playback's queue here as this browser's own playback, from
// `positionMs`, or else from where the server says its current track was left.
async function takeOver(
  sourcePlaybackId: string,
  positionMs: number | null,
  paused: boolean,
) {
  const snapshot = await fetchPlaybackQueue(sourcePlaybackId);
  await playQueue(snapshot, {
    positionMs: positionMs ?? snapshot.position_ms,
    autoplay: !paused,
  });
}

onForwardedCommand((cmd) => {
  switch (cmd.action) {
    case "play":
    case "unpause":
      resume();
      break;
    case "pause":
      pause();
      break;
    case "stop":
      stop();
      break;
    case "next_track":
      nextTrack();
      break;
    case "previous_track":
      prevTrack();
      break;
    case "seek":
      seek(cmd.position_ms / 1000);
      break;
    case "set_volume":
      setVolume(cmd.level);
      break;
    case "handoff_queue":
      acceptHandoff(cmd);
      break;
  }
});

function seek(time: number) {
  if (restored) {
    restored.positionMs = Math.round(time * 1000);
    currentTime = time;
    return;
  }
  audio.currentTime = time;
}

function setVolume(v: number) {
  volume = Math.max(0, Math.min(1, v));
  audio.volume = volume;
}

function isCurrentTrack(track: TrackResponse): boolean {
  return !!currentTrack?.id && currentTrack.id === track.id;
}

export function getPlayer() {
  return {
    get currentTrack() {
      return currentTrack;
    },
    get playbackContext() {
      return playbackContext;
    },
    get playing() {
      return playing;
    },
    get currentTime() {
      return currentTime;
    },
    get duration() {
      return duration;
    },
    get loading() {
      return loading;
    },
    get volume() {
      return volume;
    },
    get currentCover(): { url: string | null; blurhash: string | null } {
      if (!playbackContext) return { url: null, blurhash: null };
      if (!playbackContext.coverFromTrack) {
        return {
          url: playbackContext.coverUrl,
          blurhash: playbackContext.coverBlurhash,
        };
      }
      const cover = currentTrack?.releases?.[0]?.cover;
      return {
        url: cover ? coverUrl(cover.id) : null,
        blurhash: cover?.blurhash ?? null,
      };
    },
    get shuffle() {
      return shuffle;
    },
    get currentArtistNames() {
      if (!currentTrack?.id || !playbackContext) return "";
      return playbackContext.trackArtistNames[currentTrack.id] ?? "";
    },
    get queue() {
      return queue;
    },
    // The server playback this browser drives, if any.
    get playbackId() {
      return playbackId;
    },
    // A play restored after a reload that hasn't played on yet.
    get restored() {
      return restored != null;
    },
    get upNext() {
      return getUpNext();
    },
    get notice() {
      return notice;
    },
    dismissNotice,
    trackRemapped,
    playTrack,
    handOffTo,
    takeOver,
    restore,
    loadUpNext: fillUnfilled,
    togglePlayback,
    toggleShuffle,
    resume,
    pause,
    stop,
    nextTrack,
    playFromUpNext,
    prevTrack,
    seek,
    setVolume,
    isCurrentTrack,
    addToQueue,
    removeFromQueue,
    removeFromUpNext,
    clearQueue,
    clearUpNext,
  };
}
