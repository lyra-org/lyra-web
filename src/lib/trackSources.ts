// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

import type { EntryResponse, TrackSourceResponse } from "./types";

const CODEC_NAMES: Record<string, string> = {
  alac: "ALAC",
  musepack7: "Musepack",
  musepack8: "Musepack",
  opus: "Opus",
  speex: "Speex",
  vorbis: "Vorbis",
  wavpack: "WavPack",
};

function codecName(source: TrackSourceResponse): string | null {
  const codec = source.codec ?? source.container;
  if (codec == null) return null;
  if (codec.startsWith("pcm_")) return "PCM";
  return CODEC_NAMES[codec] ?? codec.toUpperCase();
}

// The copy's format, as in "FLAC · 24-bit · 96 kHz" or "MP3 · 320 kbps".
export function describeSource(source: TrackSourceResponse): string {
  const rate = source.sample_rate_hz;
  return [
    codecName(source),
    source.bit_depth != null && `${source.bit_depth}-bit`,
    rate != null && `${Number((rate / 1000).toFixed(1))} kHz`,
    source.bit_depth == null &&
      source.bitrate_bps != null &&
      `${Math.round(source.bitrate_bps / 1000)} kbps`,
    source.start_ms != null && "CUE segment",
  ]
    .filter(Boolean)
    .join(" · ");
}

// The name of the file the copy plays, or a placeholder when the caller can't
// see it.
export function sourceFileName(
  source: TrackSourceResponse,
  entries: EntryResponse[],
): string {
  const entry = entries.find((e) => e.id === source.entry_id);
  return entry?.name ?? "Unknown file";
}
