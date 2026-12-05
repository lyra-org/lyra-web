// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

import type { TrackResponse } from "./types";
import type { PlaybackContext } from "./player.svelte.ts";
import { mix } from "./mixOptions";

export type FavoritesTab = "tracks" | "albums" | "artists" | "playlists";

export type AppRoute =
  | { page: "login" }
  | { page: "libraries" }
  | { page: "library"; id: string }
  | { page: "library_artists"; id: string }
  | { page: "library_tracks"; id: string }
  | { page: "library_genres"; id: string }
  | { page: "track"; id: string }
  | { page: "album"; id: string }
  | { page: "artist"; id: string }
  | { page: "genre"; id: string }
  | { page: "playlists" }
  | { page: "playlist"; id: string }
  | { page: "favorites"; tab: FavoritesTab }
  | { page: "now_playing" }
  | { page: "link" }
  | { page: "search"; query: string };

export type HeaderMixConfig = {
  label: string;
  title: string;
  load: () => Promise<TrackResponse[]>;
  startTrack?: TrackResponse;
  cover?: { url: string | null; blurhash: string | null };
  // What a described mix can blend with.
  seed?: { id: string; label: string };
  // Where a path mix from this page starts.
  pathFrom?: TrackResponse;
};

export function headerMixForRoute(
  route: AppRoute,
  currentTrack: TrackResponse | null,
  playbackContext: PlaybackContext | null,
): HeaderMixConfig | null {
  switch (route.page) {
    case "login":
    case "link":
    case "library_artists":
    case "library_genres":
    case "playlists":
    case "favorites":
    case "search":
      return null;
    case "libraries":
    case "library":
    case "library_tracks":
      return {
        label: "Mix from recent",
        title: "Mix from recent listens",
        load: () => mix({ from_history: true }),
      };
    case "album":
      return {
        label: "Mix album",
        title: "Album mix",
        load: () => mix({ seeds: [route.id] }),
        seed: { id: route.id, label: "this album" },
      };
    case "artist":
      return {
        label: "Mix artist",
        title: "Artist mix",
        load: () => mix({ seeds: [route.id] }),
        seed: { id: route.id, label: "this artist" },
      };
    case "genre":
      return {
        label: "Mix genre",
        title: "Genre mix",
        load: () => mix({ seeds: [route.id] }),
        seed: { id: route.id, label: "this genre" },
      };
    case "playlist":
      return {
        label: "Mix playlist",
        title: "Playlist mix",
        load: () => mix({ seeds: [route.id] }),
        seed: { id: route.id, label: "this playlist" },
      };
    case "track":
      return {
        label: "Mix from track",
        title: "Similar tracks",
        load: () => mix({ seeds: [route.id], pin_seed: true }),
        seed: { id: route.id, label: "this track" },
      };
    case "now_playing":
      if (!currentTrack?.id) return null;
      return {
        label: "Mix from track",
        title: playbackContext?.title
          ? `Similar to ${playbackContext.title}`
          : "Similar tracks",
        load: () => mix({ seeds: [currentTrack.id!], pin_seed: true }),
        startTrack: currentTrack,
        seed: { id: currentTrack.id, label: `“${currentTrack.title}”` },
        pathFrom: currentTrack,
        cover: {
          url: playbackContext?.coverUrl ?? null,
          blurhash: playbackContext?.coverBlurhash ?? null,
        },
      };
    default:
      return null;
  }
}
