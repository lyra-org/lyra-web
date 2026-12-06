// This Source Code Form is subject to the terms of the Lyra Public License,
// v1.0. If a copy of the Lyra Public License was not distributed with this file,
// You can obtain one here:
// www.meshiplaw.com/lyra.

import { fetchArtistSummary } from "./api";
import type { ProviderResponse } from "./types";

// Adds to `names`, by ID, the artists of `ids` it lacks. One that fails to
// load stays out, for the caller's placeholder.
export async function loadArtistNames(
  names: Record<string, string>,
  ids: string[],
): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => !(id in names));
  const found = await Promise.all(
    missing.map((id) =>
      fetchArtistSummary(id)
        .then((a) => [id, a.name] as const)
        .catch(() => [id, null] as const),
    ),
  );
  for (const [id, name] of found) {
    if (name != null) names[id] = name;
  }
}

export function providerDisplayName(
  providers: ProviderResponse[],
  providerId: string,
): string {
  return (
    providers.find((p) => p.provider_id === providerId)?.display_name ??
    providerId
  );
}
